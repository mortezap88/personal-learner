# Firestore Security Rules Specification

## Data Invariants
1. Every document under `/users/{userId}` and its subcollections (`/memories`, `/sessions`, `/messages`) must belong strictly to `{userId}` (`ownerId == userId == request.auth.uid`), and the caller must have a verified email (`request.auth.token.email_verified == true`).
2. `UserVaultState` (`/users/{userId}`) only permits `retrieval_capacity` in `[50, 100, 200]`, `mode` in `['strict', 'creative']`, positive integer counters `next_memory_id >= 1` and `next_session_id >= 1`, bounded `last_activity_at` string, and server-verified `updatedAt == request.time`.
3. `MemorySentence` (`/users/{userId}/memories/{memoryId}`) enforces bounded `text` (`1..2000` chars), bounded `tags` array (`<= 30` entries, first element string when non-empty), immutable `ownerId` and `id`, and server-verified `updatedAt == request.time`.
4. `ReinterpretationSessionDoc` (`/users/{userId}/sessions/{sessionId}`) is append-only (`allow update: if false`), requires `session_id >= 1`, bounded diff arrays (`<= 200` each), and `createdAt == request.time`.
5. `UnprocessedChatMessage` (`/users/{userId}/messages/{messageId}`) is append-and-delete (`allow update: if false`), requires `role in ['user', 'assistant']`, bounded `text` (`1..32000` chars), valid `id`, and `createdAt == request.time`.

## The Dirty Dozen Adversarial Payloads (All Must Fail with PERMISSION_DENIED)
1. Unauthenticated read of `/users/{uid}`.
2. Cross-user read (`auth.uid != userId`) on `/users/{userId}/memories/1`.
3. Unverified email (`email_verified == false`) write to `/users/{uid}`.
4. Shadow field injection on `/users/{uid}` (`isAdmin: true`).
5. Identity spoofing (`ownerId: "victim_uid"`) on create in `/users/{attacker_uid}/memories/1`.
6. Path ID poisoning (`memoryId` longer than 128 chars or containing invalid symbols).
7. Type/enum tampering (`retrieval_capacity: 999` or `mode: "yolo"`) on `/users/{uid}`.
8. Resource poisoning (`text` > 2000 chars or `tags` > 30 items) on `MemorySentence`.
9. Array type poisoning (`tags: [123]`) on `MemorySentence`.
10. Client-forged timestamp (`updatedAt` != `request.time`) on create or update.
11. Immutable field mutation (`id` or `ownerId` changed) during `MemorySentence` update.
12. Unauthorized mutation (`update`) on immutable `ReinterpretationSessionDoc` or `UnprocessedChatMessage`.
