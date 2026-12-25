import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createAjvValidator } from '../../adapters/ajv-validator.ts';
import { createMemoryStorage } from '../../adapters/memory-storage.ts';
import { createUlidGenerator } from '../../adapters/ulid-ids.ts';
import { CURRENT_SCHEMA_VERSION } from '../../core/migrations.ts';
import { AppProviders } from '../providers.tsx';
import { createWorkspaceStore } from '../store/workspaceStore.ts';

describe('the frame around the app', () => {
  // What goes in it (the update frame) has to be there on the page that says the app is too old.
  it('is there when the workspace does not open', async () => {
    const storage = createMemoryStorage();
    await storage.save({ schemaVersion: CURRENT_SCHEMA_VERSION + 1 } as never);
    const store = createWorkspaceStore({
      storage,
      validator: createAjvValidator(),
      ids: createUlidGenerator(),
      node: 'test',
    });
    render(
      <AppProviders
        store={store}
        frame={({ children }) => (
          <>
            {children}
            <p>around</p>
          </>
        )}
      >
        <p>app content</p>
      </AppProviders>,
    );
    expect(await screen.findByRole('button', { name: 'Update' })).toBeInTheDocument();
    expect(screen.queryByText('app content')).toBeNull();
    expect(screen.getByText('around')).toBeInTheDocument();
  });
});
