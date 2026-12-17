import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseLocalBackup } from '@/lib/localBackup';
import { getProfile, getSessions, restoreLocalBackup, saveSessions } from '@/lib/storage';

const shift = {
  id: 's-1', date: '2026-12-16',
  startTime: '2026-12-16T08:00:00+07:00', endTime: '2026-12-16T12:00:00+07:00',
  entries: [{ id: 'e-1', sessionId: 's-1', timestamp: '2026-12-16T09:00:00+07:00',
    type: 'income', platform: 'grab', amount: 250, tripDuration: 900 }],
};
const profile = { vehicleType: 'electric', commissionRate: 0.2, language: 'th' };

describe('local GB Driver backup import', () => {
  beforeEach(() => localStorage.clear());

  it('restores history and settings without changing the Google token', () => {
    localStorage.setItem('gdrive_token', 'test-token');
    restoreLocalBackup(parseLocalBackup(JSON.stringify({ sessions: [shift], profile })));
    expect(getSessions()).toEqual([shift]);
    expect(getProfile()).toEqual(profile);
    expect(localStorage.getItem('app_lang')).toBe('th');
    expect(localStorage.getItem('gdrive_token')).toBe('test-token');
  });

  it('rejects malformed records and duplicate sessions without changing history', () => {
    restoreLocalBackup(parseLocalBackup(JSON.stringify({ sessions: [shift], profile })));
    const malformed = { ...shift, entries: [{ ...shift.entries[0], amount: '250' }] };
    expect(() => parseLocalBackup('not JSON')).toThrow();
    expect(() => parseLocalBackup(JSON.stringify({ sessions: [malformed] }))).toThrow();
    expect(() => parseLocalBackup(JSON.stringify({ sessions: [shift, shift] }))).toThrow();
    expect(getSessions()).toEqual([shift]);
  });

  it('keeps the local profile if the backup does not contain one', () => {
    restoreLocalBackup(parseLocalBackup(JSON.stringify({ sessions: [shift], profile })));
    restoreLocalBackup(parseLocalBackup('{"sessions":[],"profile":null}'));
    expect(getSessions()).toEqual([]);
    expect(getProfile()).toEqual(profile);
  });

  it('rolls back the history when writing new settings fails', () => {
    const data = parseLocalBackup(JSON.stringify({ sessions: [shift], profile }));
    saveSessions([]);
    const setItem = Storage.prototype.setItem;
    const mock = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'driver_profile') throw new DOMException('Storage full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    try {
      expect(() => restoreLocalBackup(data)).toThrow();
      expect(getSessions()).toEqual([]);
      expect(getProfile()).toBeNull();
    } finally {
      mock.mockRestore();
    }
  });
});
