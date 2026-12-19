import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  MAX_IMAGE_ATTACHMENTS,
  MAX_SINGLE_IMAGE_BASE64_LEN,
  MAX_TOTAL_ATTACHMENTS_BASE64_LEN,
} from '../../shared/memoryLogic';
import type { ChatImageAttachment, ChatImageMimeType } from '../../shared/types';

interface InputBarProps {
  disabled: boolean;
  onSend: (text: string, attachments?: ChatImageAttachment[]) => Promise<boolean>;
  onActivity?: (source: 'typing' | 'stt') => void;
}

const MAX_DIMENSION = 1280;

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image file'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Invalid or unsupported image'));
    img.src = src;
  });
}

async function compressImageToAttachment(
  file: File,
  index: number,
): Promise<ChatImageAttachment> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    let { naturalWidth: width, naturalHeight: height } = img;

    // Keep tiny GIFs/PNGs/WebPs as-is if already within size & dimension bounds
    const normalizedMime = file.type.toLowerCase();
    if (
      (normalizedMime === 'image/png' ||
        normalizedMime === 'image/webp' ||
        normalizedMime === 'image/gif') &&
      width <= MAX_DIMENSION &&
      height <= MAX_DIMENSION
    ) {
      const dataUrl = await readFileAsDataUrl(file);
      const commaIdx = dataUrl.indexOf(',');
      const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
      if (base64 && base64.length <= 220_000) {
        return {
          id: `img_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
          mime_type: normalizedMime as ChatImageMimeType,
          data: base64,
          ...(file.name ? { name: file.name.slice(0, 120) } : {}),
        };
      }
    }

    const scale = Math.min(1, MAX_DIMENSION / Math.max(width || 1, height || 1));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not process image in this browser');
    }

    let currentW = width;
    let currentH = height;
    for (let pass = 0; pass < 4; pass += 1) {
      canvas.width = currentW;
      canvas.height = currentH;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, currentW, currentH);
      ctx.drawImage(img, 0, 0, currentW, currentH);

      const qualities = [0.8, 0.65, 0.5];
      for (const quality of qualities) {
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const commaIdx = dataUrl.indexOf(',');
        const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
        if (base64 && base64.length <= MAX_SINGLE_IMAGE_BASE64_LEN) {
          return {
            id: `img_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
            mime_type: 'image/jpeg',
            data: base64,
            ...(file.name ? { name: file.name.slice(0, 120) } : {}),
          };
        }
      }
      currentW = Math.max(1, Math.round(currentW * 0.72));
      currentH = Math.max(1, Math.round(currentH * 0.72));
    }

    throw new Error('Image is too large even after compression.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const InputBar: React.FC<InputBarProps> = ({
  disabled,
  onSend,
  onActivity,
}) => {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ChatImageAttachment[]>([]);
  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragDepthRef = useRef(0);
  const onActivityRef = useRef(onActivity);

  useEffect(() => {
    onActivityRef.current = onActivity;
  }, [onActivity]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.ceil(el.scrollHeight), 140)}px`;
  }, [text]);

  const addImageFiles = useCallback(
    async (fileList: File[]) => {
      const imageFiles = fileList.filter((f) => f.type.startsWith('image/'));
      if (imageFiles.length === 0) {
        setAttachNotice('Only image files can be attached.');
        return;
      }

      setAttachNotice(null);
      const remainingSlots = MAX_IMAGE_ATTACHMENTS - attachments.length;
      if (remainingSlots <= 0) {
        setAttachNotice(`You can attach up to ${MAX_IMAGE_ATTACHMENTS} images per message.`);
        return;
      }

      const toProcess = imageFiles.slice(0, remainingSlots);
      if (imageFiles.length > remainingSlots) {
        setAttachNotice(`Maximum ${MAX_IMAGE_ATTACHMENTS} images per message.`);
      }

      let currentTotal = attachments.reduce((sum, a) => sum + a.data.length, 0);
      const added: ChatImageAttachment[] = [];

      for (let i = 0; i < toProcess.length; i += 1) {
        try {
          const att = await compressImageToAttachment(toProcess[i], i);
          if (currentTotal + att.data.length > MAX_TOTAL_ATTACHMENTS_BASE64_LEN) {
            setAttachNotice('Combined image size is too large. Remove an image or use a smaller photo.');
            break;
          }
          currentTotal += att.data.length;
          added.push(att);
        } catch (err: unknown) {
          setAttachNotice(err instanceof Error ? err.message : 'Could not attach image.');
        }
      }

      if (added.length > 0) {
        setAttachments((prev) => [...prev, ...added].slice(0, MAX_IMAGE_ATTACHMENTS));
        onActivityRef.current?.('typing');
        textareaRef.current?.focus();
      }
    },
    [attachments],
  );

  const handleRemoveAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    setAttachNotice(null);
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    onActivityRef.current?.('typing');
  };

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || disabled) return;
    const outgoingAttachments = attachments;
    setText('');
    setAttachments([]);
    setAttachNotice(null);
    const ok = await onSend(
      trimmed,
      outgoingAttachments.length > 0 ? outgoingAttachments : undefined,
    );
    if (!ok) {
      setText(trimmed);
      setAttachments(outgoingAttachments);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
      return;
    }
    if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete') {
      onActivityRef.current?.('typing');
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void addImageFiles(imageFiles);
    }
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      void addImageFiles(files);
    }
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-7 z-20 flex flex-col items-center px-5">
      {attachNotice && (
        <p
          role="status"
          className="pointer-events-auto mb-2 w-full max-w-[540px] rounded-xl border border-amber-200 bg-white px-3 py-1.5 text-xs font-medium text-amber-800 shadow-xs dark:border-amber-900/70 dark:bg-[#111827] dark:text-amber-300"
        >
          {attachNotice}
        </p>
      )}

      <div
        data-testid="composer-box"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`pointer-events-auto flex w-full max-w-[540px] flex-col rounded-[14px] border bg-white opacity-100 shadow-[0_4px_18px_rgba(15,23,42,0.08)] transition-[border-color,box-shadow] duration-200 dark:bg-[#111827] dark:shadow-[0_6px_24px_rgba(0,0,0,0.45)] ${
          isDragging
            ? 'border-dashed border-blue-500 ring-2 ring-blue-500/20 dark:border-blue-400 dark:ring-blue-400/25'
            : 'border-[#cbd5e1] focus-within:border-[#94a3b8] focus-within:shadow-[0_8px_24px_rgba(15,23,42,0.11)] dark:border-[#2a364d] dark:focus-within:border-[#475569] dark:focus-within:shadow-[0_10px_28px_rgba(0,0,0,0.6)]'
        }`}
      >
        {/* Image Attachment Preview Strip */}
        {attachments.length > 0 && (
          <div
            data-testid="composer-attachments"
            className="flex flex-wrap gap-2 px-3 pt-2.5 pb-1"
          >
            {attachments.map((att) => (
              <div
                key={att.id}
                className="group relative h-14 w-14 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800"
              >
                <img
                  src={`data:${att.mime_type};base64,${att.data}`}
                  alt={att.name || 'Attached image'}
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => handleRemoveAttachment(att.id)}
                  aria-label={`Remove ${att.name || 'attached image'}`}
                  className="absolute right-0.5 top-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full bg-slate-900/80 text-white transition-opacity hover:bg-slate-950 focus-visible:outline-2 focus-visible:outline-blue-500"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-end px-4 py-[5px]">
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={handleTextChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            disabled={disabled}
            enterKeyHint="send"
            placeholder={isDragging ? 'Drop image to attach...' : ''}
            aria-label="Message input"
            className="max-h-[140px] min-h-[34px] w-full flex-1 resize-none overflow-y-auto border-0 bg-white py-1.5 text-[calc(13.8px*var(--app-font-scale,1))] leading-[1.55] text-[#0f172a] placeholder:text-[#94a3b8] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden focus:outline-none disabled:opacity-60 dark:bg-[#111827] dark:text-slate-100 dark:placeholder:text-slate-500"
          />
        </div>
      </div>
    </div>
  );
};
