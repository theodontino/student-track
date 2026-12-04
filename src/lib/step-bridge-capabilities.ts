export const STEP_BRIDGE_CAPABILITIES = {
  nearbyDirect: {
    ios: true,
    android: false,
  },
  fileImport: {
    android: true,
    formats: ["STEP_V1", "STEP_V2"],
  },
  inboundContent: {
    classroomFacts: true,
    audio: true,
    avatars: true,
  },
  outboundContent: {
    avatars: true,
  },
  ownership: {
    audioArchiveAndProcessing: "student-track",
    studentPhotoArchive: "student-track",
    collectionAndTransport: "step",
  },
} as const;
