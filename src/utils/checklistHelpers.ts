import { extractChecklistFromNotes } from './jobHelpers.ts';
import { CHECKLIST_STEP_MAX_LENGTH, stripInvisibleChars } from './validation.ts';

export interface ChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

export type RawChecklistCandidate = {
  id?: unknown;
  text?: unknown;
  checked?: unknown;
  completed?: unknown;
};

export const isValidChecklistItem = (item: unknown): item is RawChecklistCandidate =>
  item != null &&
  typeof item === 'object' &&
  typeof (item as RawChecklistCandidate).text === 'string' &&
  stripInvisibleChars(String((item as RawChecklistCandidate).text)).trim().length > 0;

export const mapChecklistItem = (item: RawChecklistCandidate, idx: number): ChecklistItem => ({
  id: String(item.id || `step-${idx + 1}`),
  text: stripInvisibleChars(String(item.text))
    .trim()
    .slice(0, CHECKLIST_STEP_MAX_LENGTH),
  checked: Boolean(item.checked || item.completed || false),
});

export const parseChecklistFromNotes = (
  notes: string | null | undefined,
  jobId?: string | null
): ChecklistItem[] => {
  if (notes) {
    if (notes.startsWith('CHECKLIST:')) {
      try {
        const parsed: unknown = JSON.parse(notes.replace('CHECKLIST:', ''));
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter(isValidChecklistItem).map(mapChecklistItem);
        }
      } catch {
        // Fall through
      }
    } else {
      try {
        const parsed: unknown = JSON.parse(notes);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as { checklist?: unknown };
          if (Array.isArray(obj.checklist) && obj.checklist.length > 0) {
            return obj.checklist.filter(isValidChecklistItem).map(mapChecklistItem);
          }
        }
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter(isValidChecklistItem).map(mapChecklistItem);
        }
      } catch {
        // Fall through
      }
    }
  }

  if (jobId) {
    try {
      const cached = localStorage.getItem(`checklist_job_${jobId}`);
      if (cached) {
        const parsed: unknown = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter(isValidChecklistItem).map(mapChecklistItem);
        }
      }
    } catch {
      // Fall through
    }
  }

  return [];
};

export const DEFAULT_CHECKLIST_STEPS: ChecklistItem[] = [
  { id: '1', text: 'Confirm site contact and review work scope', checked: false },
  { id: '2', text: 'Perform safety inspection and locate shut-off valves', checked: false },
  { id: '3', text: 'Identify source of issue / leak and isolate system', checked: false },
  { id: '4', text: 'Prepare replacement parts, clean joint surfaces', checked: false },
  { id: '5', text: 'Execute main repair / pipe replacement', checked: false },
  { id: '6', text: 'Pressure test lines and inspect for new leaks', checked: false },
  { id: '7', text: 'Restore utility service and verify operational status', checked: false },
  { id: '8', text: 'Clean work area and dispose of debris', checked: false },
];

/**
 * Parses a raw JSON checklist cache string, recovering gracefully from corrupted
 * JSON, non-array payloads, or malformed items.
 */
export function parseChecklistCache(rawJson: string | null | undefined): ChecklistItem[] | null {
  if (!rawJson) return null;

  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }

    const sanitized: ChecklistItem[] = [];
    parsed.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const candidate = entry as {
        id?: unknown;
        text?: unknown;
        checked?: unknown;
        completed?: unknown;
      };
      if (typeof candidate.text !== 'string') return;
      const cleanText = stripInvisibleChars(candidate.text)
        .trim()
        .slice(0, CHECKLIST_STEP_MAX_LENGTH);
      if (!cleanText) return;

      sanitized.push({
        id:
          candidate.id != null && String(candidate.id).trim() !== ''
            ? String(candidate.id)
            : `step-${idx + 1}`,
        text: cleanText,
        checked: Boolean(candidate.checked ?? candidate.completed ?? false),
      });
    });

    return sanitized.length > 0 ? sanitized : null;
  } catch {
    return null;
  }
}

/**
 * Merges a dispatcher's authoritative checklist template with cached technician
 * checked states, falling back to cached items or default steps when no template exists.
 */
export function mergeChecklistTemplateAndCache(
  dispatcherTemplate: ChecklistItem[] | null,
  cachedItems: ChecklistItem[] | null,
  defaults: ChecklistItem[] = DEFAULT_CHECKLIST_STEPS
): ChecklistItem[] {
  if (dispatcherTemplate && dispatcherTemplate.length > 0) {
    if (!cachedItems || cachedItems.length === 0) {
      return dispatcherTemplate;
    }

    const checkedMap = new Map(cachedItems.map((item) => [item.id, item.checked]));
    return dispatcherTemplate.map((item) => ({
      ...item,
      checked: checkedMap.has(item.id) ? Boolean(checkedMap.get(item.id)) : item.checked,
    }));
  }

  if (cachedItems && cachedItems.length > 0) {
    return cachedItems;
  }

  return defaults;
}

export interface ResolveChecklistParams {
  jobId: string;
  notes?: string | null;
  secondaryNotes?: string | null;
  serviceRequestId?: string | null;
  readStorage?: (key: string) => string | null;
}

/**
 * Resolves the effective checklist for a job by reading dispatcher templates
 * from primary/secondary notes and merging any cached technician progress.
 */
export function resolveChecklistForJob({
  jobId,
  notes,
  secondaryNotes,
  serviceRequestId,
  readStorage,
}: ResolveChecklistParams): ChecklistItem[] {
  const primaryTemplate = extractChecklistFromNotes(notes);
  const secondaryTemplate =
    primaryTemplate.length > 0 ? [] : extractChecklistFromNotes(secondaryNotes);
  const dispatcherTemplate =
    primaryTemplate.length > 0
      ? primaryTemplate
      : secondaryTemplate.length > 0
        ? secondaryTemplate
        : null;

  const storageReader =
    readStorage ??
    ((key: string) =>
      typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null);

  let cachedItems: ChecklistItem[] | null = null;
  const cacheKeys = Array.from(
    new Set([jobId, serviceRequestId].filter((v): v is string => Boolean(v)))
  );
  for (const keyId of cacheKeys) {
    const parsed = parseChecklistCache(storageReader(`checklist_job_${keyId}`));
    if (parsed && parsed.length > 0) {
      cachedItems = parsed;
      break;
    }
  }

  return mergeChecklistTemplateAndCache(dispatcherTemplate, cachedItems);
}
