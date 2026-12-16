export {
  base64url,
  LinkError,
  MAX_FRAME,
  MAX_PLAINTEXT,
  type RandomBytes,
  SESSION_DATA_MAGIC,
  startsWith,
  text,
  unbase64,
  utf8,
} from "./core/bytes.ts";
export { sha256Hex } from "./core/digest.ts";
export {
  createEndpoint,
  destroyEndpoint,
  dhPublic,
  type EndpointKeys,
  endpointKeys,
  safetyCode,
  sharedSecret,
  sign,
  verify,
} from "./keys/endpoint.ts";
export { NoiseChannel, type ResumeMaterial } from "./noise/channel.ts";
export { type HandshakeOptions, NoiseHandshake } from "./noise/handshake.ts";
export { acceptIdentity, identityProof, pairingLease } from "./pairing/identity.ts";
export {
  assertPhoneControlCurrent,
  signPhoneControl,
  verifyPhoneControl,
} from "./pairing/phone-control.ts";
export { phoneRunnerPath } from "./pairing/phone-runner-path.ts";
export { openPhoneRunnerSession } from "./pairing/phone-runner-session.ts";
export { createPairingPayload, decodePairing, encodePairing, relayAddress } from "./pairing/qr.ts";
export { pairingPrologue, pairingRoom } from "./pairing/room.ts";
export { decodeRunnerPairCode, runnerPairCode, runnerPairRoom } from "./pairing/runner.ts";
export {
  connectRunnerSession,
  pairRunnerSession,
  receivePairMessage,
  runnerRoomKey,
} from "./pairing/runner-session.ts";
export {
  credentialMatches,
  deriveRoomKey,
  isRoomPeriodValid,
  openPushRoute,
  ROOM_PERIOD_MS,
  ROOM_PREJOIN_MS,
  ROOM_ROTATION_WINDOW_MS,
  type RoomTicket,
  roomPeriod,
  roomTicket,
  validateRoomTicket,
} from "./room/index.ts";
export { runnerDeviceId } from "./room/runner.ts";
export {
  CAP_COUNTER_EPOCH,
  CAP_ICE_RESTART,
  CAP_RELAY_MAILBOX,
  CAP_SESSION_RESUME,
  decodeCapabilities,
  encodeCapabilities,
  PHONE_LINK_CAPABILITIES,
  RUNNER_LINK_CAPABILITIES,
} from "./transport/capabilities.ts";
export {
  type ConnectProgress,
  networkErrorClass,
  observeConnectSocket,
  type RelayConnectStep,
  RunnerLinkError,
  type RunnerLinkStage,
  runnerLinkFailure,
} from "./transport/connect-progress.ts";
export {
  DATA_CHANNEL_FRAGMENT,
  DATA_CHANNEL_HEADER,
  type DataChannelEvent,
  type DataChannelLike,
  type DataChannelTransportOptions,
  dataChannelTransport,
} from "./transport/datachannel.ts";
export {
  type AcceptOrResumeResult,
  acceptConnectionOrResume,
  type EstablishNoiseOptions,
  establishNoise,
  type HandshakeFailurePhase,
  NoiseHandshakeError,
} from "./transport/handshake.ts";
export {
  dataOnlyRtcSdp,
  ICE_DISCONNECTED_GRACE_MS,
  iceVerdict,
  parseRtcCandidate,
} from "./transport/ice.ts";
export {
  LINK_SUMMARY_WINDOW_MS,
  type LinkReason,
  type LinkSummary,
  LinkSummaryLog,
  type LinkSummaryOutcome,
  type LinkSummarySnapshot,
  type LinkTransitionOutcome,
  linkReason,
  linkSummaryKey,
  plannedLinkEnd,
} from "./transport/link-summary.ts";
export type { LinkWire } from "./transport/path-endpoint.ts";
export {
  type LinkPath,
  PATH_BYE_REASONS,
  type PathByeReason,
  type PathEvent,
  type PathKind,
  PathSession,
  type PathSessionOptions,
} from "./transport/path-session.ts";
export { PathSignaling } from "./transport/path-signaling.ts";
export { type BinaryTransport, encryptedPort } from "./transport/port.ts";
export {
  ResumableDirectProbes,
  type ResumableDirectWire,
  ResumableSignalingBridge,
} from "./transport/resumable-direct.ts";
export {
  ResumablePathSession,
  type ResumablePathSessionOptions,
  type ResumablePathState,
  type ResumableRelayWire,
} from "./transport/resumable-paths.ts";
export {
  MAX_UNACKED_BYTES,
  MAX_UNACKED_FRAMES,
  RESUME_TTL_MS,
  ResumableSession,
  type ResumableSessionOptions,
  type WireSlot,
} from "./transport/resumable-session.ts";
export {
  buildResumeAck,
  buildResumeRej,
  buildResumeReq,
  deriveEpochChannel,
  FRAME_TYPE_ACK,
  FRAME_TYPE_CONTROL,
  FRAME_TYPE_DATA,
  isResumeAck,
  isResumeRej,
  isResumeReq,
  isSessionDataFrame,
  MAX_SESSION_PLAINTEXT,
  openSessionFrame,
  parseResumeAck,
  parseResumeRej,
  parseResumeReq,
  peekSessionFrameHeader,
  ResumeRejectedError,
  type ResumeRejectReason,
  sealSessionFrame,
  sessionIdHex,
  verifyResumeAck,
  verifyResumeReq,
} from "./transport/resume-protocol.ts";
export {
  DirectConnectionError,
  type DirectDiagnostic,
  DirectDiagnosticSchema,
  type DirectDiagnosticSink,
  type DirectFailure,
  DirectFailureSchema,
  DirectSkipped,
  directDiagnostics,
  type RtcState,
  RtcStateSchema,
  rtcCandidateType,
} from "./transport/rtc-diagnostics.ts";
export { type PathStats, PathStatsSchema, rtcPathStats } from "./transport/rtc-stats.ts";
export {
  DEFAULT_RTT_WINDOW,
  MAX_RTT_SAMPLE_MS,
  monotonicNow,
  type PathLatency,
  pathLatencyDisplayChanged,
  pathLatencyEqual,
  type RttSnapshot,
  RttTracker,
  rttSnapshotEqual,
} from "./transport/rtt.ts";
export { admitRunnerPort, connectRunnerSocket } from "./transport/runner-direct.ts";
export {
  connectRunnerPunch,
  isRunnerPunchMessage,
  RunnerPunchRequestSchema,
} from "./transport/runner-punch.ts";
export { openRunnerRelay } from "./transport/runner-relay.ts";
export {
  createRunnerDrain,
  drainRunnerConnection,
  RunnerDrainError,
  resumeRunnerDrain,
  runnerRetryDelay,
  waitRunnerRetry,
} from "./transport/runner-retry.ts";
export {
  connectRelay,
  type SocketConstructor,
  type SocketEvent,
  type SocketLike,
  type SocketOptions,
  socketCloseReason,
} from "./transport/socket.ts";
export {
  DIRECT_SIGNAL_METHODS,
  type DirectChannel,
  type DirectIceController,
  type DirectRole,
  type DirectSignalingOptions,
  type DirectSignalMethod,
  type EstablishDirectNoiseOptions,
  establishDirectNoise,
  type NegotiateDirectOptions,
  negotiateDirect,
  type RtcPeerFactory,
  type RtcPeerLike,
} from "./transport/upgrade.ts";
