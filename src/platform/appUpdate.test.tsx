import { render, screen } from '@testing-library/react-native';

import { ThemeProvider } from '@/ui';

import { RELOAD_GUARD_MS, reloadAllowed, UPDATE_CHECK_MS, updateCheckDue, updateNoticeDue } from './appUpdate';
import { useAppUpdate as nativeUseAppUpdate } from './pwa.native';
import { UpdateNotice } from './UpdateNotice';

describe('updateNoticeDue', () => {
  it('stays quiet on the first run', () => {
    expect(updateNoticeDue(null, 'abc')).toBe(false);
  });
  it('stays quiet when the version is unchanged or unknown', () => {
    expect(updateNoticeDue('abc', 'abc')).toBe(false);
    expect(updateNoticeDue('abc', null)).toBe(false);
  });
  it('is due after a new version took over', () => {
    expect(updateNoticeDue('abc', 'def')).toBe(true);
  });
});

describe('updateCheckDue', () => {
  it('checks the first time, then at most once per interval', () => {
    expect(updateCheckDue(null, 1000)).toBe(true);
    expect(updateCheckDue(1000, 1000 + UPDATE_CHECK_MS - 1)).toBe(false);
    expect(updateCheckDue(1000, 1000 + UPDATE_CHECK_MS)).toBe(true);
  });
});

describe('reloadAllowed', () => {
  it('allows the first self-reload and blocks a quick second one (no loop)', () => {
    expect(reloadAllowed(null, 5000)).toBe(true);
    expect(reloadAllowed(5000, 5000 + RELOAD_GUARD_MS - 1)).toBe(false);
    expect(reloadAllowed(5000, 5000 + RELOAD_GUARD_MS)).toBe(true);
  });
  it('ignores a stored time from the future (clock change)', () => {
    expect(reloadAllowed(9000, 5000)).toBe(true);
  });
});

describe('UpdateNotice on phones', () => {
  it('never reports an update', () => {
    const update = nativeUseAppUpdate();
    expect(update.updated).toBe(false);
    expect(update.ready).toBe(false);
    expect(() => update.reload()).not.toThrow();
    expect(() => update.dismissReady()).not.toThrow();
    expect(() => update.dismiss()).not.toThrow();
  });
  it('renders nothing', async () => {
    await render(
      <ThemeProvider initialPreference="light">
        <UpdateNotice />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('update-notice')).toBeNull();
  });
});
