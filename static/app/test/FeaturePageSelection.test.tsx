import { render, screen } from '@testing-library/react';
import { act, useEffect } from 'react';
import { describe, expect, it } from 'vitest';
import { ChangeSelectionProvider, useChangeSelection } from '../src/lib/changeSelection';
import { RouterProvider, useRouter } from '../src/lib/router';

type Nav = Pick<ReturnType<typeof useRouter>, 'navigatePath' | 'navigate'>;
const holder: { nav: Nav | null } = { nav: null };

function Probe() {
  const { lastChecked } = useChangeSelection();
  const { navigatePath, navigate } = useRouter();
  useEffect(() => {
    holder.nav = { navigatePath, navigate };
  }, [navigatePath, navigate]);
  return <p>last:{lastChecked ?? 'none'}</p>;
}

describe('change selection survives leaving Readiness checks', () => {
  it('keeps the last checked key for the gate, drift and passport screens', async () => {
    render(
      <RouterProvider>
        <ChangeSelectionProvider>
          <Probe />
        </ChangeSelectionProvider>
      </RouterProvider>,
    );
    expect(screen.getByText('last:none')).toBeInTheDocument();
    await act(async () => holder.nav!.navigatePath('/readiness-checks?change=MC-62'));
    expect(screen.getByText('last:MC-62')).toBeInTheDocument();
    await act(async () => holder.nav!.navigate('gate'));
    expect(screen.getByText('last:MC-62')).toBeInTheDocument();
  });
});
