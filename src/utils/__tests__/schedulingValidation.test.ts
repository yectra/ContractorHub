import assert from 'node:assert';
import {
  getTodayString,
  getCalendarMinDateString,
  isDateWithinCalendarRange,
  isPastDateTime,
  parseTimeToMinutes,
  formatHourToString,
  formatTimeSlot,
  checkIntervalOverlap,
  findTechnicianConflict,
  parseStartHour,
  parseDurationHours,
  resolveRequestSchedule,
  resolveRequestTimeForGridHour,
} from '../jobHelpers.ts';
import {
  getAllowedStatusActions,
  normalizeJobStatus,
  toServiceRequestStatus,
  validateStatusTransition,
} from '../jobStateMachine.ts';

console.log('--- Running Scheduling Validation Unit Tests ---');

// 1. Time parsing tests
assert.strictEqual(parseTimeToMinutes('08:00 AM'), 480, '08:00 AM should be 480 min');
assert.strictEqual(parseTimeToMinutes('09:00 AM'), 540, '09:00 AM should be 540 min');
assert.strictEqual(parseTimeToMinutes('10:30 AM'), 630, '10:30 AM should be 630 min');
assert.strictEqual(parseTimeToMinutes('12:00 PM'), 720, '12:00 PM should be 720 min');
assert.strictEqual(parseTimeToMinutes('01:00 PM'), 780, '01:00 PM should be 780 min');
assert.strictEqual(parseTimeToMinutes('03:00 PM'), 900, '03:00 PM should be 900 min');
assert.strictEqual(parseTimeToMinutes('05:00 PM'), 1020, '05:00 PM should be 1020 min');
console.log('✓ Time parsing to minutes passed');

// 2. Format hour and time slot tests
assert.strictEqual(formatHourToString(8), '08:00 AM');
assert.strictEqual(formatHourToString(12), '12:00 PM');
assert.strictEqual(formatHourToString(13), '01:00 PM');
assert.strictEqual(formatHourToString(17), '05:00 PM');
assert.strictEqual(formatTimeSlot(8, 10), '08:00 AM - 10:00 AM');
assert.strictEqual(formatTimeSlot(13, 15), '01:00 PM - 03:00 PM');
console.log('✓ Formatting helpers passed');

// 3. Past Date / Time validation
const today = getTodayString();
const pastDate = '2020-01-01';
const futureDate = '2099-12-31';

assert.strictEqual(isPastDateTime(pastDate, '10:00 AM'), true, 'Past date should be detected as past');
assert.strictEqual(isPastDateTime(pastDate, 10), true, 'Past date with numeric hour should be past');
assert.strictEqual(isPastDateTime(futureDate, '08:00 AM'), false, 'Future date should not be past');
assert.strictEqual(isPastDateTime(futureDate, 8), false, 'Future date with numeric hour should not be past');

// Same day time checks
const now = new Date();
const currentHour = now.getHours();
if (currentHour > 7) {
  // An hour that has definitely passed earlier today
  const pastHour = currentHour - 1;
  assert.strictEqual(isPastDateTime(today, pastHour), true, `Hour ${pastHour} today should be in the past`);
}
if (currentHour < 23) {
  // An hour in the future today
  const futureHour = currentHour + 1;
  assert.strictEqual(isPastDateTime(today, futureHour), false, `Hour ${futureHour} today should not be past`);
}
console.log('✓ Past date/time checks passed');

// 4. Overlap check math: newStart < existingEnd && newEnd > existingStart
// Case A: Strict overlap
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 8, targetDuration: 2, existingStart: 9, existingDuration: 2 }),
  true,
  '8-10 overlaps with 9-11'
);
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 9, targetDuration: 2, existingStart: 8, existingDuration: 2 }),
  true,
  '9-11 overlaps with 8-10'
);
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 8, targetDuration: 4, existingStart: 9, existingDuration: 2 }),
  true,
  '9-11 is enclosed in 8-12'
);

// Case B: Adjacent (back-to-back) slots do NOT overlap
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 8, targetDuration: 2, existingStart: 10, existingDuration: 2 }),
  false,
  '8-10 does NOT overlap with 10-12 (back to back)'
);
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 10, targetDuration: 2, existingStart: 8, existingDuration: 2 }),
  false,
  '10-12 does NOT overlap with 8-10 (back to back)'
);

// Case C: Completely separated
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 8, targetDuration: 1, existingStart: 14, existingDuration: 2 }),
  false,
  '8-9 does not overlap with 14-16'
);

// Case D: Zero duration / point in time handling
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 9, targetDuration: 0, existingStart: 8, existingDuration: 2 }),
  true,
  'Point in time at 9 falls inside 8-10'
);
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 8, targetDuration: 2, existingStart: 9, existingDuration: 0 }),
  true,
  'Point in time at 9 falls inside target 8-10'
);
assert.strictEqual(
  checkIntervalOverlap({ targetStart: 11, targetDuration: 0, existingStart: 8, existingDuration: 2 }),
  false,
  'Point in time at 11 is outside 8-10'
);
console.log('✓ Interval overlap logic passed');

// 5. findTechnicianConflict tests
const mockScheduledJobs = [
  {
    id: 'job-1',
    techId: 'tech-bob',
    serviceRequestId: 'sr-1',
    scheduledDate: '2026-12-01',
    startHour: 9,
    duration: 2, // 9:00 AM - 11:00 AM
    status: 'Scheduled',
  },
  {
    id: 'job-2',
    techId: 'tech-bob',
    serviceRequestId: 'sr-2',
    scheduledDate: '2026-12-01',
    startHour: 13,
    duration: 3, // 1:00 PM - 4:00 PM
    status: 'Scheduled',
  },
  {
    id: 'job-3',
    techId: 'tech-bob',
    serviceRequestId: 'sr-3',
    scheduledDate: '2026-12-01',
    startHour: 16,
    duration: 2,
    status: 'Cancelled', // Cancelled job should NOT conflict
  },
  {
    id: 'job-4',
    techId: 'tech-alice',
    serviceRequestId: 'sr-4',
    scheduledDate: '2026-12-01',
    startHour: 9,
    duration: 2, // Alice is scheduled at 9-11
    status: 'Scheduled',
  },
];

// Test overlap detected on Bob: 10:00 AM - 12:00 PM overlaps with Bob's job-1 (9-11)
const conflict1 = findTechnicianConflict({
  techId: 'tech-bob',
  scheduledDate: '2026-12-01',
  startHour: 10,
  duration: 2,
  scheduledJobs: mockScheduledJobs,
});
assert.strictEqual(conflict1.hasConflict, true, 'Conflict should be detected for 10-12 overlapping 9-11');
assert.strictEqual(conflict1.conflictingJob?.id, 'job-1');
assert.strictEqual(conflict1.formattedSlot, '09:00 AM - 11:00 AM');

// Test non-overlapping slot for Bob: 11:00 AM - 1:00 PM is between job-1 and job-2
const noConflictBob = findTechnicianConflict({
  techId: 'tech-bob',
  scheduledDate: '2026-12-01',
  startHour: 11,
  duration: 2,
  scheduledJobs: mockScheduledJobs,
});
assert.strictEqual(noConflictBob.hasConflict, false, '11-1 should not conflict with Bob');

// Test different technician: Charlie at 9-11 has no conflict
const noConflictCharlie = findTechnicianConflict({
  techId: 'tech-charlie',
  scheduledDate: '2026-12-01',
  startHour: 9,
  duration: 2,
  scheduledJobs: mockScheduledJobs,
});
assert.strictEqual(noConflictCharlie.hasConflict, false, 'Charlie has no jobs scheduled');

// Test different date: Bob on 2026-12-02 at 9-11 has no conflict
const noConflictDate = findTechnicianConflict({
  techId: 'tech-bob',
  scheduledDate: '2026-12-02',
  startHour: 9,
  duration: 2,
  scheduledJobs: mockScheduledJobs,
});
assert.strictEqual(noConflictDate.hasConflict, false, 'Bob has no jobs on 2026-12-02');

// Test cancelled job exclusion: Bob at 16 (4 PM - 6 PM) overlaps with job-3 which is Cancelled
const noConflictCancelled = findTechnicianConflict({
  techId: 'tech-bob',
  scheduledDate: '2026-12-01',
  startHour: 16,
  duration: 2,
  scheduledJobs: mockScheduledJobs,
});
assert.strictEqual(noConflictCancelled.hasConflict, false, 'Cancelled jobs should not produce conflicts');

// Test self-exclusion: Rescheduling job-1 itself from 9-11 to 9:30-11:30
const selfExclusion = findTechnicianConflict({
  techId: 'tech-bob',
  scheduledDate: '2026-12-01',
  startHour: 9,
  duration: 2,
  excludeJobId: 'job-1',
  scheduledJobs: mockScheduledJobs,
});
assert.strictEqual(selfExclusion.hasConflict, false, 'Editing job-1 should exclude itself from conflict check');

console.log('✓ findTechnicianConflict test scenarios passed');

// 6. 3-month past + future calendar date range checks
const refDec2 = new Date(2026, 11, 2); // Dec 2, 2026
assert.strictEqual(getCalendarMinDateString(3, refDec2), '2026-09-02', '3 months before Dec 2, 2026 is Sep 2, 2026');

const refMay31 = new Date(2026, 4, 31); // May 31, 2026 (non-leap year)
assert.strictEqual(getCalendarMinDateString(3, refMay31), '2026-02-28', 'May 31 - 3 months clamps to Feb 28 in non-leap year');

const refMay31Leap = new Date(2024, 4, 31); // May 31, 2024 (leap year)
assert.strictEqual(getCalendarMinDateString(3, refMay31Leap), '2024-02-29', 'May 31 - 3 months clamps to Feb 29 in leap year');

assert.strictEqual(isDateWithinCalendarRange('2026-09-02', 3, refDec2), true, 'Boundary date 3 months ago should be within range');
assert.strictEqual(isDateWithinCalendarRange('2026-10-15', 3, refDec2), true, 'Past date within 3 months should be allowed');
assert.strictEqual(isDateWithinCalendarRange('2026-12-02', 3, refDec2), true, 'Today should be allowed');
assert.strictEqual(isDateWithinCalendarRange('2027-06-15', 3, refDec2), true, 'Future date should be allowed');
assert.strictEqual(isDateWithinCalendarRange('2026-09-01', 3, refDec2), false, 'Date older than 3 months should be rejected');
console.log('✓ 3-month past + future calendar range helpers passed');

// 7. Unassigned request -> dispatcher assignment schedule consistency checks
assert.strictEqual(parseStartHour('10:30 AM'), 10);
assert.strictEqual(parseDurationHours('3 hours'), 3);

const matchingDrop = resolveRequestSchedule(
  {
    scheduledDate: '2026-12-20',
    requestTime: '10:30 AM',
    estimatedDuration: '3 hours',
  },
  null,
  '2026-12-20',
  10
);
assert.strictEqual(matchingDrop.originalDate, '2026-12-20');
assert.strictEqual(matchingDrop.effectiveOriginalDate, '2026-12-20');
assert.strictEqual(matchingDrop.originalStartHour, 10);
assert.strictEqual(matchingDrop.originalRequestTime, '10:30 AM');
assert.strictEqual(matchingDrop.duration, 3);
assert.strictEqual(matchingDrop.hasScheduleMismatch, false, 'Matching date and grid hour should not flag mismatch');

const mismatchedDateDrop = resolveRequestSchedule(
  {
    scheduledDate: '2026-12-20',
    requestTime: '01:00 PM',
    estimatedDuration: '4 hours',
  },
  null,
  '2026-12-15',
  13
);
assert.strictEqual(mismatchedDateDrop.hasScheduleMismatch, true, 'Different drop date should flag mismatch');
assert.strictEqual(mismatchedDateDrop.originalDate, '2026-12-20');
assert.strictEqual(mismatchedDateDrop.originalStartHour, 13);
assert.strictEqual(mismatchedDateDrop.duration, 4);

const mismatchedTimeDrop = resolveRequestSchedule(
  {
    scheduledDate: '2026-12-20',
    requestTime: '01:00 PM',
    estimatedDuration: '2 hours',
  },
  null,
  '2026-12-20',
  9
);
assert.strictEqual(mismatchedTimeDrop.hasScheduleMismatch, true, 'Different drop hour should flag mismatch');
assert.strictEqual(mismatchedTimeDrop.originalStartHour, 13);

const legacyNoDateDrop = resolveRequestSchedule(
  {
    requestTime: '08:00 AM',
    estimatedDuration: '2 hours',
  },
  null,
  '2026-12-18',
  8
);
assert.strictEqual(legacyNoDateDrop.originalDate, null);
assert.strictEqual(legacyNoDateDrop.effectiveOriginalDate, '2026-12-18');
assert.strictEqual(legacyNoDateDrop.hasScheduleMismatch, false);

assert.strictEqual(
  resolveRequestTimeForGridHour('10:30 AM', 10),
  '10:30 AM',
  'Same grid hour should preserve minute precision'
);
assert.strictEqual(
  resolveRequestTimeForGridHour('10:30 AM', 14),
  '02:00 PM',
  'Moving to a different grid hour should update requestTime to formatted 12-hour slot'
);
console.log('✓ Schedule consistency resolution helpers passed');

// 8. Assigned -> Unassigned and Re-assignment FSM transition checks
const unconfirmedUnassign = validateStatusTransition('Assigned', 'Unassigned', {
  role: 'Admin',
  confirmed: false,
});
assert.strictEqual(unconfirmedUnassign.valid, false);
assert.strictEqual(unconfirmedUnassign.code, 'CONFIRMATION_REQUIRED');

const confirmedUnassign = validateStatusTransition('Assigned', 'Unassigned', {
  role: 'Admin',
  confirmed: true,
});
assert.strictEqual(confirmedUnassign.valid, true, 'Confirmed Admin unassign from Assigned must succeed');
assert.strictEqual(confirmedUnassign.from, 'Scheduled');
assert.strictEqual(confirmedUnassign.to, 'Unassigned');
assert.strictEqual(toServiceRequestStatus(confirmedUnassign.to), 'Unassigned');

const sameStatusReassign = validateStatusTransition('Assigned', 'Assigned', {
  role: 'Admin',
  confirmed: true,
  allowSameStatus: true,
});
assert.strictEqual(sameStatusReassign.valid, true, 'Re-assignment within Assigned status must succeed');
assert.strictEqual(normalizeJobStatus('Assigned'), 'Scheduled');

const adminUnassignActions = getAllowedStatusActions('Scheduled', 'Admin', {
  includeUnassign: true,
});
assert.strictEqual(
  adminUnassignActions.some((a) => a.targetStatus === 'Unassigned'),
  true,
  'Admin status actions must include Unassign when includeUnassign is enabled'
);
console.log('✓ Assignment & unassignment FSM transition checks passed');

console.log('--- ALL VALIDATION UNIT TESTS PASSED SUCCESSFULLY ---');
