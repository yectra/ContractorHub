export interface JobLikeRecord {
  id?: string | null;
  jobNumber?: string | null;
  job_number?: string | null;
  serviceRequestId?: string | null;
  srId?: string | null;
}

/**
 * Generates a collision-safe, human-readable unique job number using a base36
 * millisecond timestamp paired with a 4-character cryptographic random suffix
 * (e.g., "J-M5X9K2-A7F3"), avoiding 4-digit hash collisions.
 */
export function generateUniqueJobNumber(): string {
  const tsPart = Date.now().toString(36).toUpperCase();
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let randPart = '';

  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(4);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) {
      randPart += alphabet[bytes[i] % alphabet.length];
    }
  } else {
    for (let i = 0; i < 4; i++) {
      randPart += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  }

  return `J-${tsPart}-${randPart}`;
}

/**
 * Resolves the canonical unique job identifier from a job object, service request object,
 * or ID string.
 *
 * In this system, ScheduledJob records represent scheduled calendar assignments for a
 * primary ServiceRequest. The canonical unique business identifier shared between
 * Dispatcher and Technician views is the ServiceRequest ID (or persisted `jobNumber`
 * when explicitly queried).
 */
export function getCanonicalJobId(
  jobOrId?: string | JobLikeRecord | null,
  scheduledJobs?: JobLikeRecord[]
): string {
  if (!jobOrId) return '';

  if (typeof jobOrId === 'object' && jobOrId !== null) {
    return (
      jobOrId.serviceRequestId ||
      jobOrId.srId ||
      jobOrId.id ||
      jobOrId.jobNumber ||
      jobOrId.job_number ||
      ''
    );
  }

  const str = String(jobOrId).trim();
  if (!str) return '';

  // If a scheduledJobs array is provided and str matches a job.id, resolve to its canonical serviceRequestId
  if (Array.isArray(scheduledJobs) && scheduledJobs.length > 0) {
    const match = scheduledJobs.find((j) => j && (j.id === str || j.serviceRequestId === str));
    if (match && match.serviceRequestId) {
      return match.serviceRequestId;
    }
  }

  // Fallback to localStorage lookup in browser if str is a scheduled job ID ("job-...")
  if (typeof window !== 'undefined' && str.startsWith('job-')) {
    try {
      const cached = localStorage.getItem('mock_scheduled_jobs');
      if (cached) {
        const jobs = JSON.parse(cached) as unknown;
        if (Array.isArray(jobs)) {
          const match = jobs.find(
            (j): j is JobLikeRecord =>
              typeof j === 'object' && j !== null && (j as JobLikeRecord).id === str
          );
          if (match && match.serviceRequestId) {
            return match.serviceRequestId;
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  return str;
}

/**
 * Extracts a persisted `jobNumber` from a job/request object or matching record
 * in `scheduledJobs`, returning null when absent.
 */
function resolvePersistedJobNumber(
  jobOrId?: string | JobLikeRecord | null,
  scheduledJobs?: JobLikeRecord[]
): string | null {
  if (!jobOrId) return null;

  if (typeof jobOrId === 'object' && jobOrId !== null) {
    const direct = (jobOrId.jobNumber ?? jobOrId.job_number)?.trim();
    if (direct) return direct;

    if (Array.isArray(scheduledJobs) && scheduledJobs.length > 0) {
      const targetSrId = jobOrId.serviceRequestId || jobOrId.srId || jobOrId.id;
      const match = scheduledJobs.find(
        (j) =>
          j &&
          ((jobOrId.id && j.id === jobOrId.id) ||
            (targetSrId && (j.serviceRequestId === targetSrId || j.id === targetSrId)))
      );
      const matchedNum = (match?.jobNumber ?? match?.job_number)?.trim();
      if (matchedNum) return matchedNum;
    }
    return null;
  }

  const str = String(jobOrId).trim();
  if (!str) return null;

  if (Array.isArray(scheduledJobs) && scheduledJobs.length > 0) {
    const match = scheduledJobs.find(
      (j) => j && (j.id === str || j.serviceRequestId === str)
    );
    const matchedNum = (match?.jobNumber ?? match?.job_number)?.trim();
    if (matchedNum) return matchedNum;
  }

  return null;
}

/**
 * Formats a job or service request into its display Job Number.
 * Prefers the persisted `jobNumber` field when present; falls back to a
 * deterministic unsigned 32-bit hash ("J1000"–"J9999") only for legacy
 * records that predate persisted `jobNumber`.
 */
export function formatJobNumber(
  jobOrId?: string | JobLikeRecord | null,
  scheduledJobs?: JobLikeRecord[]
): string {
  const persisted = resolvePersistedJobNumber(jobOrId, scheduledJobs);
  if (persisted) {
    return persisted;
  }

  const canonicalId = getCanonicalJobId(jobOrId, scheduledJobs);
  if (!canonicalId || typeof canonicalId !== 'string' || canonicalId.trim() === '') {
    return 'J0000';
  }

  const clean = canonicalId.trim();

  // Consistent 32-bit integer string hash (djb2 variant) for legacy records without jobNumber
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = (hash << 5) - hash + clean.charCodeAt(i);
    hash |= 0; // Convert to signed 32-bit integer
  }

  // Unsigned right shift avoids Math.abs(-2147483648) signed overflow edge case
  const unsignedHash = hash >>> 0;
  const code = 1000 + (unsignedHash % 9000);

  return `J${code}`;
}

