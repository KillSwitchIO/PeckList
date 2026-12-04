import { act, render, screen } from '@testing-library/react';
import { Suspense, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LoadBoundary } from './layout/LoadBoundary.tsx';
import { lazyPart } from './lazyParts.ts';

// Startup (2026-12-04): a task's details, the sign-in pages and the like load on first use, or
// ahead once the lists are up, not before them.

function Counter({ label }: { label: string }) {
  const [n, setN] = useState(0);
  return (
    <button type="button" onClick={() => setN((value) => value + 1)}>
      {label} {n}
    </button>
  );
}

const gone = () => new TypeError('Failed to fetch dynamically imported module: /assets/x.js');

describe('a part of the frame that loads on first use', () => {
  it('waits inside its Suspense the first time', async () => {
    const Part = lazyPart(() => Promise.resolve(Counter));
    render(
      <Suspense fallback={<p>Waiting</p>}>
        <Part label="Details" />
      </Suspense>,
    );
    expect(screen.getByText('Waiting')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Details 0' })).toBeInTheDocument();
  });

  it('once fetched ahead, shows in the same render, with no wait', async () => {
    const Part = lazyPart(() => Promise.resolve(Counter));
    await Part.preload();
    render(
      <Suspense fallback={<p>Waiting</p>}>
        <Part label="Details" />
      </Suspense>,
    );
    expect(screen.queryByText('Waiting')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Details 0' })).toBeInTheDocument();
  });

  it('is not put on screen afresh when its load ends after it came on screen', async () => {
    const Part = lazyPart(() => Promise.resolve(Counter));
    const { rerender } = render(
      <Suspense fallback={null}>
        <Part label="Details" />
      </Suspense>,
    );
    const button = await screen.findByRole('button', { name: 'Details 0' });
    act(() => button.click());
    rerender(
      <Suspense fallback={null}>
        <Part label="Details" />
      </Suspense>,
    );
    // The same part, its state kept.
    expect(screen.getByRole('button', { name: 'Details 1' })).toBe(button);
  });

  it('a fetch ahead that failed is asked for again when the part is wanted', async () => {
    const load = vi
      .fn<() => Promise<typeof Counter>>()
      .mockRejectedValueOnce(gone())
      .mockResolvedValue(Counter);
    const Part = lazyPart(load);
    await expect(Part.preload()).rejects.toThrow();
    render(
      <LoadBoundary fallback={<p>Could not load</p>}>
        <Suspense fallback={null}>
          <Part label="Details" />
        </Suspense>
      </LoadBoundary>,
    );
    expect(await screen.findByRole('button', { name: 'Details 0' })).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('one that could not load says so, and loads on the next try', async () => {
    const load = vi
      .fn<() => Promise<typeof Counter>>()
      .mockRejectedValueOnce(gone())
      .mockResolvedValue(Counter);
    const Part = lazyPart(load);
    const view = (key: string) => (
      <LoadBoundary key={key} fallback={<p>Could not load</p>}>
        <Suspense fallback={null}>
          <Part label="Details" />
        </Suspense>
      </LoadBoundary>
    );
    const { rerender } = render(view('task-1'));
    expect(await screen.findByText('Could not load')).toBeInTheDocument();
    // Another task opened: a new boundary, so the part is asked for again.
    rerender(view('task-2'));
    expect(await screen.findByRole('button', { name: 'Details 0' })).toBeInTheDocument();
  });
});
