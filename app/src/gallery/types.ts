import type { CognitoConfig } from './adminAuth';
import type {
  Camera,
  CameraCapability,
  CameraSettings,
  DeleteTarget,
  HubSchedule,
  ScheduleConfig,
} from '../api/types';

/**
 * The gallery's view of the backend (#258): one end user sorts recordings by
 * thumbnail on his laptop, asks for some videos and deletes the rest.
 *
 * Every state here is what the hub has confirmed, except the two "requested"
 * states, which only mean the request is stored and waits for the hub.
 */

export type RecordingState =
  /** Thumbnail only; nothing asked for yet. */
  | 'new'
  /** Video asked for; the hub fetches it at its next contact. */
  | 'videoRequested'
  /** The video is ready to be saved on the laptop. */
  | 'videoReady'
  /** Delete asked for; can be withdrawn until the hub picks it up. */
  | 'deleteRequested'
  /** Deleted on the camera, confirmed by the hub. */
  | 'deleted'
  /** The last request failed; `failReason` says why. */
  | 'failed';

/**
 * One recording as the user sees it: a video and the photo the camera takes
 * with it, which are two files with their own numbers, e.g. DSCF0011.JPG and
 * DSCF0012.AVI. The mediaIds stay the keys.
 */
export interface Recording {
  /** Key of the recording: the video's mediaId, else the photo's. */
  mediaId: number;
  /** Every file of the recording (photo and video). */
  mediaIds: number[];
  camId: string;
  /** 2 if the recording has a video, else 0 (photo only). */
  fileType: 0 | 2;
  /** The files' names on the camera's SD card, photo first, e.g. ["DSCF0011.JPG", "DSCF0012.AVI"]. */
  cameraFiles: string[];
  /** Camera wall clock read as if it were UTC (docs/clock.md). */
  mediaTime: number;
  thumbUrl: string;
  state: RecordingState;
  /** With `videoReady`: where to download the video. */
  videoUrl?: string;
  /** File name to save the video under on the laptop, without folder. */
  fileName: string;
  /** With `failed`: a reason the user can understand (German). */
  failReason?: string;
  /** Deleted on the camera and kept here (#461). */
  goneFromCamera?: boolean;
}

export interface GalleryCamera {
  camId: string;
  name: string;
  /** Hidden by the user (#273); listed only to show it again. */
  hidden?: boolean;
  /** The camera's state at its last read (#304); absent if unknown. */
  batPercent?: number;
  sdCard?: 'ok' | 'missing' | 'unknown';
  sdFreeMB?: number;
  sdTotalMB?: number;
  /** Last read, Unix seconds; 0 = never. */
  lastRead?: number;
  /** The camera's settings and what it offers (#368); absent if unknown. */
  settings?: CameraSettings;
  capability?: CameraCapability;
  /** A change waits for the hub (`requested`) or the hub has it (`delivered`). */
  settingsPending?: CameraSettings;
  settingsState?: 'requested' | 'delivered';
  /** The last change failed: the hub's reason. */
  settingsError?: string;
}

/** Longest camera name the backend accepts. */
export const MAX_CAMERA_NAME = 40;

export interface GalleryStatus {
  /** Last contact with the hub, Unix seconds; 0 = never. */
  lastContact: number;
  /** Expected next contact, Unix seconds; absent if unknown. */
  nextContact?: number;
  /** Hub battery in percent; absent if unknown. */
  hubBatPercent?: number;
  /** The hub's cell was charging at the last contact; absent if unknown. */
  hubCharging?: boolean;
  /** Change of its charge in %/h (the gauge's estimate); absent from older firmware. */
  hubChargeRate?: number;
  /** Temperature of the hub's cell, °C; absent without a sensor. */
  hubBatTemperature?: number;
  /** The hub the schedule belongs to (the one heard from most recently); absent if unknown. */
  hub?: {
    hubId: string;
    cameraPlan?: string;
    config: ScheduleConfig;
    /** Where a delete applies (#461). */
    deleteTargets: DeleteTarget[];
    /** The hub's firmware can delete by target; else only camera and gallery (#461). */
    deletesByTarget: boolean;
    /** What the hub reported at its last check-in (#431). */
    schedule?: HubSchedule;
  };
  cameras: GalleryCamera[];
}

/** Who is signed in; only the admin gets the admin view (#264). */
export interface Me {
  userId: number;
  name: string;
  admin: boolean;
}

/** A gallery user as the admin sees him (#552). */
export interface AdminUser {
  userId: number;
  name: string;
  /** `service`: the access for Claude (#552). */
  role: 'user' | 'admin' | 'service';
  /** Locked out: his link does not work until he gets a new one. */
  locked: boolean;
  hubIds: string[];
}

/** The read-only access for Claude (#552); not available without Cognito. */
export type ServiceAccess =
  | { available: false }
  | {
      available: true;
      enabled: boolean;
      /** What to enter in Claude. */
      url: string;
      clientId?: string;
      /** Connections that were used and not ended, the latest first. */
      connections: Array<{ since: number; lastUsed: number }>;
    };

/** One line of the admin audit log (#259); `at` in Unix seconds. */
export interface AuditEntry {
  at: number;
  actor: number;
  action:
    | 'elevate'
    | 'elevateFailed'
    | 'elevateLocked'
    | 'createUser'
    | 'setUserHubs'
    | 'rotateUser'
    | 'revokeUser'
    | 'deleteUser'
    | 'serviceEnabled'
    | 'serviceEnded'
    | 'serviceConnected'
    | 'serviceRead'
    | 'shareCreated'
    | 'shareRevoked';
  target?: number;
  /** Name of a deleted user, who is no longer in the list. */
  targetName?: string;
}

/** A camera a hub heard in its scans (#297, #298). */
export interface FoundCamera {
  hubId: string;
  bleAddress: string;
  /** new: not decided; approved: the hub reads it; excluded: not read. */
  state: 'new' | 'approved' | 'excluded';
  /** Set once the hub has read it. */
  camId?: string;
  /** The camera's name, else the advertised name. */
  name: string;
  rssi?: number;
  /** When the hub heard it last, Unix seconds. */
  lastSeen: number;
}

/** A battery/SD sample (#76). */
export interface Sample {
  at: number;
  batPercent?: number;
  /** The hub was charging at this value, so the percentage means little (#421). */
  charging?: boolean;
  /** Change of the hub's charge in %/h at this value. */
  chargeRate?: number;
  /** Cell voltage of the hub, mV (#421). */
  millivolts?: number;
  sdFreeMB?: number;
  /** °C: the camera's own reading, or the cell of the hub. */
  temperature?: number;
}

/** A hub's data volume on one UTC day and transport (#415); an estimate. */
export interface DataUsageDay {
  /** UTC day, `YYYY-MM-DD`. */
  day: string;
  transport: 'wifi' | 'modem' | 'ethernet';
  txBytes: number;
  rxBytes: number;
}

/** Data volume of a hub: the previous and the current month (#415). */
export interface HubUsage {
  /** Monthly plan in MB, set by the admin. */
  budgetMB?: number;
  days: DataUsageDay[];
}

/** The last 30 days of a hub and its cameras, oldest first. */
export interface HubHistory {
  hub: Sample[];
  cameras: Array<{ camId: string; name: string; samples: Sample[] }>;
}

/** Something the admin should look at (#265); `faultText()` words it. */
export interface Fault {
  kind:
    | 'hubNeverSeen'
    | 'hubSilent'
    | 'hubBatteryCritical'
    | 'hubBatteryLow'
    | 'cameraBatteryCritical'
    | 'cameraBatteryLow'
    | 'sdMissing'
    | 'sdFull'
    | 'sdNearlyFull'
    | 'requestsFailed'
    | 'firmwareDowngrade'
    | 'firmwareUpdateFailed'
    | 'hubMemoryLow'
    | 'powerModeMismatch'
    | 'cameraNotRead';
  level: 'error' | 'warning';
  camId?: string;
  /** Percent, free MB, seconds overdue or number of failed requests. */
  value?: number;
  detail?: string;
  since?: number;
}

/** A hub in the admin view (#264), as `GET /v1/admin/hubs` returns it. */
export interface AdminHub {
  hubId: string;
  name: string;
  firmware?: string;
  batPercent?: number;
  /** The hub's cell was charging at the last contact; absent if unknown. */
  charging?: boolean;
  /** Change of its charge in %/h (the gauge's estimate); absent from older firmware. */
  chargeRate?: number;
  /** Temperature of the hub's cell, °C; absent without a sensor. */
  batTemperature?: number;
  /** How the last check-in came in (#149). */
  powerMode?: 'mains' | 'battery';
  uplink?: 'wifi' | 'modem' | 'ethernet';
  /** Modem signal in dBm, only while the hub syncs over the modem. */
  modemSignalDbm?: number;
  /** Mobile network of the last modem connect; only while the hub syncs over the modem. */
  modemOperator?: string;
  /** Monthly data plan in MB, set by the admin (#415). */
  dataBudgetMB?: number;
  /** Lowest free memory of the last reported cycle, bytes (#149). */
  memory?: {
    cycle: number;
    heapMin: number;
    psramMin?: number;
    stackSession?: number;
    stackUplink?: number;
    stackController?: number;
  };
  /** Last check-in, Unix seconds; 0 = never. */
  lastSeen: number;
  schedule?: HubSchedule;
  scheduleConfig: ScheduleConfig;
  cameras: Camera[];
  users: Array<{ userId: number; name?: string; role?: AdminUser['role'] }>;
  /** Errors first (#265). */
  faults: Fault[];
  /**
   * The last firmware events, newest first (#149); absent on older backends.
   * `result` only where the hub reported the update itself; `skipped` is a
   * release the hub held back (`to`, empty if the hub was stopped
   * before it read the manifest) for `reason`.
   */
  firmwareChanges?: Array<{
    at: number;
    from: string;
    to: string;
    result?: 'installed' | 'rolledBack' | 'failed' | 'skipped';
    reason?: string;
  }>;
}

/** A link to one recording that opens without the app (#444). */
export interface ShareLink {
  id: string;
  camId: string;
  mediaId: number;
  /** `thumb`: the picture; `video`: the video (only when it is in the cloud). */
  kind: 'thumb' | 'video';
  /** The page shows the camera's name. */
  showCamera: boolean;
  created: number;
  /** Unix seconds. */
  expiresAt: number;
}

export interface ShareOptions {
  days: 1 | 7 | 30;
  kind: 'thumb' | 'video';
  showCamera: boolean;
}

export interface GalleryApi {
  readonly isDemo: boolean;
  status(): Promise<GalleryStatus>;
  /** All recordings of a camera that are not deleted yet, newest first. */
  recordings(camId: string): Promise<Recording[]>;
  /** `mediaIds`: the videos' mediaIds. */
  requestVideos(camId: string, mediaIds: number[]): Promise<void>;
  /**
   * `mediaIds`: every file of the recordings to delete. `targets`: where
   * (#461); absent: the hub's setting.
   */
  requestDelete(camId: string, mediaIds: number[], targets?: DeleteTarget[]): Promise<void>;
  /** Withdraws the requests for a recording the hub has not picked up yet. */
  withdraw(camId: string, recording: Recording): Promise<void>;
  /** Makes a link to the picture or video of a recording (#444); `url` is shown only now. */
  shareRecording(recording: Recording, options: ShareOptions): Promise<ShareLink & { url: string }>;
  /** The user's active links. */
  shares(): Promise<ShareLink[]>;
  /** Makes a link useless at once. */
  revokeShare(id: string): Promise<void>;
  /** The video file of a recording in state `videoReady`. */
  download(recording: Recording): Promise<Blob>;
  /** Gives the camera the name the user sees (#273); returns the stored name. */
  renameCamera(camId: string, name: string): Promise<string>;
  /** Hides the camera in the gallery or shows it again (#273). */
  setCameraHidden(camId: string, hidden: boolean): Promise<void>;
  /** Changes the camera's settings at the next contact; only the changed fields (#368). */
  changeSettings(camId: string, settings: CameraSettings): Promise<void>;
  /** Takes back a change the hub has not received yet; false if it has (#368). */
  withdrawSettings(camId: string): Promise<boolean>;
  /** Cameras the user's hubs heard, read or not (#298). */
  foundCameras(): Promise<FoundCamera[]>;
  /**
   * Asks every hub of the user to read its cameras at the next contact; the
   * scan finds new ones (#308). `requested` = camera reads asked for; 0 if no
   * hub has a camera yet (it scans at every planned read anyway).
   */
  requestScan(): Promise<{ requested: number; nextContact?: number }>;
  /** Take a found camera in (with a name) or stop reading it (#298). */
  decideCamera(
    hubId: string,
    bleAddress: string,
    state: 'approved' | 'excluded',
    name?: string,
  ): Promise<void>;
  me(): Promise<Me>;
  /** Battery history of one of the user's hubs and its cameras (#431). */
  hubHistory(hubId: string): Promise<HubHistory>;
  /** Data volume of one of the user's hubs (#431). */
  hubUsage(hubId: string): Promise<HubUsage>;
  /** What needs a look at one of the user's hubs, without the technical faults (#431). */
  hubHints(hubId: string): Promise<Fault[]>;
  /** Admin only: every hub with cameras and users. */
  adminHubs(): Promise<AdminHub[]>;
  /** Admin only: battery history of a hub and its cameras (#76). */
  adminHistory(hubId: string): Promise<HubHistory>;
  /** Admin only: data volume of a hub, previous and current month (#415). */
  adminUsage(hubId: string): Promise<HubUsage>;
  /** Admin only: sets the monthly data plan in MB; undefined removes it (#415). */
  setDataBudget(hubId: string, budgetMB: number | undefined): Promise<void>;
  /** Whether an admin session is active; without one the admin view asks for a code (#259). */
  elevated(): boolean;
  /**
   * Admin only: exchanges the 6-digit code from the authenticator app for a
   * 15-minute admin session (#259). Throws an `ApiError` (401 wrong code, 429
   * locked, 403 no second factor).
   */
  elevate(code: string): Promise<void>;
  /** How the admin signs in with Cognito (#552); undefined: with a TOTP code. */
  adminLogin(): Promise<CognitoConfig | undefined>;
  /** Leaves the page for the login. */
  startAdminLogin(config: CognitoConfig): Promise<void>;
  /** Whether there is a Cognito sign-in to end. */
  canSignOut(): boolean;
  /** Ends the Cognito sign-in and leaves the page. */
  signOut(): Promise<void>;
  /** Admin only: the access for Claude (#552). */
  serviceAccess(): Promise<ServiceAccess>;
  /** Admin only: switches it on for these hubs. */
  enableService(hubIds: string[]): Promise<void>;
  /** Admin only: ends it at once, with all its connections. */
  endService(): Promise<void>;
  /** Admin only: every user, also those without a hub (#552). */
  adminUsers(): Promise<AdminUser[]>;
  /** Admin only: replaces the hubs an ordinary user sees (#552). */
  setUserHubs(userId: number, hubIds: string[]): Promise<void>;
  /** Admin only: a new ordinary user who sees these hubs; the token is shown once. */
  createUser(
    name: string,
    hubIds: string[],
  ): Promise<{ userId: number; name: string; token: string }>;
  /** Admin only: new token for a user; the old link stops working (#259). */
  rotateUser(userId: number): Promise<{ name: string; token: string }>;
  /** Admin only: locks a user out until he gets a new token (#259). */
  revokeUser(userId: number): Promise<void>;
  /** Admin only: deletes a user or another admin for good, with his login (#552). */
  deleteUser(userId: number): Promise<void>;
  /** Admin only: the newest audit entries (#259). */
  adminAudit(): Promise<AuditEntry[]>;
  /** Replaces the schedule set in the app; an empty object leaves it to the hub. */
  setSchedule(hubId: string, config: ScheduleConfig): Promise<void>;
  /** Where a delete applies for the hub, at least one target (#461). */
  setDeleteTargets(hubId: string, targets: DeleteTarget[]): Promise<void>;
  /** Asks the hub to read the camera at its next check-in. */
  readCamera(camId: string): Promise<void>;
  /** Tag of the newest firmware release, undefined if unknown (#149). */
  latestFirmware(): Promise<string | undefined>;
}
