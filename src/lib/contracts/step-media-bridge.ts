import { z } from "zod";

export const STEP_AUDIO_SEGMENT_V1 = "step.student-track-audio-segment.v1" as const;
export const STEP_LOCAL_AVATARS_V1 = "step.student-track-local-avatars.v1" as const;
export const STEP_AVATAR_REQUEST_V1 = "step.student-track-avatar-request.v1" as const;
export const ST_AVATAR_BATCH_V1 = "student-track.step-avatar-batch.v1" as const;
export const ST_MEDIA_RECEIPT_V1 = "student-track.step-media-receipt.v1" as const;

const id = z.string().trim().min(1).max(200);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const avatarHash = z.string().regex(/^[a-f0-9]{16}$/);

export const StepAudioSegmentV1Schema = z.object({
  format: z.literal(STEP_AUDIO_SEGMENT_V1),
  transferId: id,
  revision: z.number().int().min(1).max(1_000_000),
  stepSessionId: id,
  totalSegments: z.number().int().min(1).max(10_000),
  segment: z.object({
    segmentIndex: z.number().int().min(1).max(10_000),
    fileName: z.string().trim().min(1).max(240),
    startedAtUTC: z.iso.datetime(),
    endedAtUTC: z.iso.datetime(),
    monotonicOffsetSec: z.number().finite().min(0).max(86_400),
    durationSec: z.number().finite().gt(0).max(1_800),
    byteCount: z.number().int().min(1).max(6 * 1024 * 1024),
    sha256,
  }).strict(),
  audioBase64: z.string().min(4).max(8 * 1024 * 1024),
}).strict();

export const StepLocalAvatarsV1Schema = z.object({
  format: z.literal(STEP_LOCAL_AVATARS_V1),
  transferId: id,
  revision: z.number().int().min(1).max(1_000_000),
  entries: z.array(z.object({
    studentId: id,
    avatarHash,
    source: z.enum(["localCamera", "localPhotoLibrary"]),
    jpegBase64: z.string().min(4).max(2 * 1024 * 1024),
  }).strict()).min(1).max(60),
}).strict();

export const StepAvatarRequestV1Schema = z.object({
  format: z.literal(STEP_AVATAR_REQUEST_V1),
  transferId: id,
  revision: z.number().int().min(1).max(1_000_000),
  hashes: z.array(avatarHash).min(1).max(60),
}).strict();

export const StepMediaReceiptV1Schema = z.object({
  format: z.literal(ST_MEDIA_RECEIPT_V1),
  transferId: id,
  revision: z.number().int().min(1).optional(),
  kind: z.enum(["audio", "photos"]),
  status: z.enum(["receiving", "ready", "received_pending_review"]),
  receivedSha256s: z.array(sha256).max(10_000).optional(),
  photoIds: z.array(id).max(60).optional(),
}).strict();

export type StepAudioSegmentV1 = z.infer<typeof StepAudioSegmentV1Schema>;
export type StepLocalAvatarsV1 = z.infer<typeof StepLocalAvatarsV1Schema>;
export type StepAvatarRequestV1 = z.infer<typeof StepAvatarRequestV1Schema>;
export type StepMediaReceiptV1 = z.infer<typeof StepMediaReceiptV1Schema>;
