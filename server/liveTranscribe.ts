import type { Server as HttpServer } from 'node:http';
import { AudioTranscriptionConfigMode, Modality, type LiveServerMessage } from '@google/genai';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  STT_ALLOWED_LANGUAGE_CODES,
  getSttReconnectDelayMs,
  sanitizeSttTranscriptText,
  shouldSendActivityHeartbeat,
} from '../shared/memoryLogic.ts';
import { getLiveAiClient } from './gemini.ts';
import { memoryEngine } from './memoryEngine.ts';

const UPSTREAM_RENEWAL_MS = 9 * 60 * 1000; // Proactively rotate upstream Live session before 10m limit
const WS_KEEPALIVE_MS = 20 * 1000; // Keep WebSocket alive across proxies during pauses
const MAX_PENDING_AUDIO_CHUNKS = 32; // ~8 seconds max audio buffer during brief upstream reconnect

interface ExtendedServerContent {
  inputTranscription?: { text?: string; finished?: boolean };
  input_transcription?: { text?: string; finished?: boolean };
  interimInputTranscription?: { text?: string };
  interim_input_transcription?: { text?: string };
  modelTurn?: { parts?: Array<{ text?: string }> };
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function attachLiveTranscribeWebSocket(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = req.url ? new URL(req.url, 'http://localhost').pathname : '';
    if (pathname !== '/api/transcribe-ws') {
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (clientWs) => {
    let clientClosed = false;
    let session: Awaited<ReturnType<ReturnType<typeof getLiveAiClient>['live']['connect']>> | null =
      null;
    let isConnecting = false;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let renewalTimer: NodeJS.Timeout | null = null;
    let keepaliveTimer: NodeJS.Timeout | null = null;
    let reconnectAttempt = 0;
    let lastSttActivityMs = 0;
    let lastFinalText = '';
    const pendingAudioChunks: string[] = [];

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (renewalTimer) {
        clearTimeout(renewalTimer);
        renewalTimer = null;
      }
    };

    const closeCurrentSession = () => {
      if (renewalTimer) {
        clearTimeout(renewalTimer);
        renewalTimer = null;
      }
      const active = session;
      session = null;
      if (active) {
        try {
          active.close();
        } catch {
          // ignore
        }
      }
    };

    const cleanup = (reason?: string) => {
      if (clientClosed) return;
      clientClosed = true;
      clearTimers();
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      if (reason) {
        sendJson(clientWs, { type: 'ended', reason });
      }
      closeCurrentSession();
      try {
        if (clientWs.readyState === clientWs.OPEN) {
          clientWs.close();
        }
      } catch {
        // ignore
      }
    };

    const markSttActive = () => {
      const nowMs = Date.now();
      if (shouldSendActivityHeartbeat(lastSttActivityMs, nowMs)) {
        lastSttActivityMs = nowMs;
        void memoryEngine.recordActivity('stt').catch(() => {});
      }
    };

    keepaliveTimer = setInterval(() => {
      if (clientClosed || clientWs.readyState !== clientWs.OPEN) return;
      try {
        clientWs.ping();
      } catch {
        // ignore
      }
    }, WS_KEEPALIVE_MS);

    const scheduleUpstreamReconnect = (isProactiveRenewal: boolean, lastErrorMsg?: string) => {
      if (clientClosed || clientWs.readyState !== clientWs.OPEN) return;
      if (reconnectTimer || isConnecting) return;

      const attempt = isProactiveRenewal ? 0 : reconnectAttempt;
      const delayMs = isProactiveRenewal ? 50 : getSttReconnectDelayMs(attempt);

      if (delayMs === null) {
        sendJson(clientWs, {
          type: 'error',
          error: lastErrorMsg || 'Live transcription stream disconnected.',
        });
        cleanup('upstream_error');
        return;
      }

      if (!isProactiveRenewal) {
        reconnectAttempt += 1;
      }

      sendJson(clientWs, { type: 'session_reset' });
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connectUpstream(true);
      }, delayMs);
    };

    const connectUpstream = async (isReconnect: boolean): Promise<void> => {
      if (clientClosed || clientWs.readyState !== clientWs.OPEN || isConnecting) {
        return;
      }
      isConnecting = true;
      lastFinalText = '';

      try {
        const liveAi = getLiveAiClient();
        let openedSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

        const nextSession = await liveAi.live.connect({
          model: 'gemini-3.5-transcribe-live',
          config: {
            responseModalities: [Modality.TEXT],
            inputAudioTranscription: {
              mode: AudioTranscriptionConfigMode.SMART,
              languageCodes: [...STT_ALLOWED_LANGUAGE_CODES],
            },
          },
          callbacks: {
            onopen: () => {
              if (clientClosed) return;
              reconnectAttempt = 0;
              markSttActive();
              sendJson(clientWs, { type: isReconnect ? 'reconnected' : 'ready' });
            },
            onmessage: (message: LiveServerMessage) => {
              if (clientClosed || session !== openedSession) return;
              const content = message.serverContent as
                | (ExtendedServerContent & { turnComplete?: boolean })
                | undefined;
              if (!content) return;

              const finalObj = content.inputTranscription ?? content.input_transcription;
              const interim =
                content.interimInputTranscription?.text ??
                content.interim_input_transcription?.text;

              if (finalObj?.text) {
                reconnectAttempt = 0;
                markSttActive();
                const cleaned = sanitizeSttTranscriptText(finalObj.text);
                if (cleaned) {
                  if (finalObj.finished === false) {
                    sendJson(clientWs, { type: 'interim', text: cleaned });
                  } else {
                    const normalized = cleaned.trim();
                    if (normalized && normalized !== lastFinalText) {
                      lastFinalText = normalized;
                      sendJson(clientWs, { type: 'final', text: cleaned });
                    }
                  }
                }
              } else if (typeof interim === 'string' && interim.length > 0) {
                reconnectAttempt = 0;
                markSttActive();
                const cleanedInterim = sanitizeSttTranscriptText(interim);
                if (cleanedInterim) {
                  sendJson(clientWs, { type: 'interim', text: cleanedInterim });
                }
              }

              if (content.turnComplete) {
                lastFinalText = '';
              }
            },
            onerror: (err: unknown) => {
              if (clientClosed || session !== openedSession) return;
              const msg = err instanceof Error ? err.message : 'Live transcription stream error';
              closeCurrentSession();
              scheduleUpstreamReconnect(false, msg);
            },
            onclose: () => {
              if (clientClosed || session !== openedSession) return;
              session = null;
              if (renewalTimer) {
                clearTimeout(renewalTimer);
                renewalTimer = null;
              }
              scheduleUpstreamReconnect(false);
            },
          },
        });

        openedSession = nextSession;

        if (clientClosed || clientWs.readyState !== clientWs.OPEN) {
          try {
            nextSession.close();
          } catch {
            // ignore
          }
          return;
        }

        session = nextSession;
        reconnectAttempt = 0;

        // Flush any buffered audio captured during the brief upstream reconnect
        while (pendingAudioChunks.length > 0) {
          const chunk = pendingAudioChunks.shift();
          if (chunk) {
            nextSession.sendRealtimeInput({
              audio: { data: chunk, mimeType: 'audio/pcm;rate=16000' },
            });
          }
        }

        // Proactively rotate upstream session before Gemini Live's 10m hard window expires
        if (renewalTimer) clearTimeout(renewalTimer);
        renewalTimer = setTimeout(() => {
          if (clientClosed || session !== nextSession) return;
          closeCurrentSession();
          scheduleUpstreamReconnect(true);
        }, UPSTREAM_RENEWAL_MS);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to initialize live transcription';
        scheduleUpstreamReconnect(false, msg);
      } finally {
        isConnecting = false;
      }
    };

    void connectUpstream(false);

    clientWs.on('message', (raw) => {
      if (clientClosed) return;
      try {
        const parsed = JSON.parse(raw.toString()) as { audio?: string; hasVoice?: boolean };
        if (parsed.hasVoice) {
          markSttActive();
        }
        if (typeof parsed.audio === 'string' && parsed.audio.length > 0) {
          if (session) {
            session.sendRealtimeInput({
              audio: { data: parsed.audio, mimeType: 'audio/pcm;rate=16000' },
            });
          } else {
            if (pendingAudioChunks.length >= MAX_PENDING_AUDIO_CHUNKS) {
              pendingAudioChunks.shift();
            }
            pendingAudioChunks.push(parsed.audio);
          }
        }
      } catch {
        // ignore malformed client frame
      }
    });

    clientWs.on('close', () => {
      cleanup();
    });
  });
}

