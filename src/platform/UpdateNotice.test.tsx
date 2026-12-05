import { fireEvent, render, screen } from '@testing-library/react-native';

import { ThemeProvider } from '@/ui';

import type { AppUpdate } from './appUpdate';
import { platformCopy } from './copy';
import { UpdateNotice } from './UpdateNotice';

const noop = () => {};
let mockState: AppUpdate = { updated: false, dismiss: noop, ready: false, reload: noop, dismissReady: noop };
jest.mock('./pwa', () => ({ useAppUpdate: () => mockState }));

async function show(state: Partial<AppUpdate>) {
  mockState = { updated: false, dismiss: jest.fn(), ready: false, reload: jest.fn(), dismissReady: jest.fn(), ...state };
  await render(
    <ThemeProvider initialPreference="light">
      <UpdateNotice />
    </ThemeProvider>,
  );
  return mockState;
}

it('renders nothing without an update', async () => {
  await show({});
  expect(screen.queryByTestId('update-notice')).toBeNull();
  expect(screen.queryByTestId('update-ready')).toBeNull();
});

it('shows "Updated" and dismisses on press', async () => {
  const state = await show({ updated: true });
  expect(screen.getByText(platformCopy.updated)).toBeTruthy();
  await fireEvent.press(screen.getByTestId('update-notice'));
  expect(state.dismiss).toHaveBeenCalledTimes(1);
});

it('offers Reload when a new version is ready, and can be dismissed', async () => {
  const state = await show({ ready: true });
  expect(screen.getByText(platformCopy.updateReady)).toBeTruthy();
  expect(screen.queryByTestId('update-notice')).toBeNull();
  await fireEvent.press(screen.getByTestId('update-reload'));
  expect(state.reload).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId('update-ready-dismiss'));
  expect(state.dismissReady).toHaveBeenCalledTimes(1);
});
