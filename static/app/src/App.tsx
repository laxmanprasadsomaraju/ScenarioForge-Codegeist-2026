import { lazy, Suspense } from 'react';
import { ChangeSelectionProvider } from './lib/changeSelection';
import { RehearsalSourceProvider } from './lib/rehearsalSource';
import { CheckLogProvider } from './lib/checkLog';
import { ExerciseProvider } from './lib/exercises';
import { RouterProvider, useRouter } from './lib/router';
import { SiteProvider } from './lib/site';
import { AppearanceProvider, subtreeAttributes } from './lib/appearance';
import { FeatureSlotsProvider, type FeatureSlots } from './lib/features';
import { Shell } from './components/Shell';
import { ScreenErrorBoundary, ScreenSkeleton } from './components/States';
import { ChangesPage } from './pages/Changes';
import { OverviewPage } from './pages/Overview';
import { FEATURE_PAGES, isFeaturePage } from './lib/featurePages';

// Overview and Changes are the screens people land on, so they ship in the
// entry chunk. The rest load on first visit, each as its own chunk.
const SimulationsPage = lazy(() =>
  import('./pages/Simulations').then((m) => ({ default: m.SimulationsPage })),
);
const ReportsPage = lazy(() => import('./pages/Reports').then((m) => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() =>
  import('./pages/Settings').then((m) => ({ default: m.SettingsPage })),
);
const RecoveryPlansPage = lazy(() =>
  import('./pages/RecoveryPlans').then((m) => ({ default: m.RecoveryPlansPage })),
);
const ReadinessPage = lazy(() =>
  import('./pages/Readiness').then((m) => ({ default: m.ReadinessPage })),
);
// Help & Guides is static text and images: its own chunk, fetched on first visit.
// Drift is a placeholder until a feature is mounted in its slot: its own chunk.
const DriftPage = lazy(() => import('./pages/Drift').then((m) => ({ default: m.DriftPage })));
const HelpPage = lazy(() => import('./pages/Help').then((m) => ({ default: m.HelpPage })));
// The crisis room is the largest screen and few people open it: always its own chunk.
const CrisisRoomPage = lazy(() =>
  import('./pages/CrisisRoom').then((m) => ({ default: m.CrisisRoomPage })),
);

const NO_SLOTS: FeatureSlots = {};

function Screen() {
  const { route } = useRouter();
  if (isFeaturePage(route.id)) {
    const Page = FEATURE_PAGES[route.id];
    return <Page />;
  }
  switch (route.id) {
    case 'overview':
      return <OverviewPage />;
    case 'changes':
      return <ChangesPage />;
    case 'plans':
      return <RecoveryPlansPage />;
    case 'readiness':
      return <ReadinessPage />;
    case 'crisis-room':
      return <CrisisRoomPage />;
    case 'simulations':
      return <SimulationsPage />;
    case 'reports':
      return <ReportsPage />;
    case 'drift':
      return <DriftPage />;
    case 'help':
      return <HelpPage />;
    case 'settings':
      return <SettingsPage />;
  }
}

export function App({
  hostTheming,
  initialHostThemed = null,
  slots = NO_SLOTS,
}: {
  /** Jira's theming call, started in main.tsx before the first render. */
  hostTheming?: Promise<boolean>;
  initialHostThemed?: boolean | null;
  /** Components for features built in other lanes; empty slots show "Not available yet". */
  slots?: FeatureSlots;
} = {}) {
  return (
    <AppearanceProvider hostTheming={hostTheming} initialHostThemed={initialHostThemed}>
      {(mode) => (
        // The app root: an ADS subtree theme when Light or Dark overrides Jira's choice.
        <div className="app-root" {...subtreeAttributes(mode)}>
          <FeatureSlotsProvider slots={slots}>
            <AppContent />
          </FeatureSlotsProvider>
        </div>
      )}
    </AppearanceProvider>
  );
}

function AppContent() {
  return (
    <SiteProvider>
      <RouterProvider>
        <ChangeSelectionProvider>
          <RehearsalSourceProvider>
            <ExerciseProvider>
              <CheckLogProvider>
                <Shell>
                  <RoutedScreen />
                </Shell>
              </CheckLogProvider>
            </ExerciseProvider>
          </RehearsalSourceProvider>
        </ChangeSelectionProvider>
      </RouterProvider>
    </SiteProvider>
  );
}

function RoutedScreen() {
  const { route } = useRouter();
  // Keyed by route so a failed chunk load on one screen does not stick to the next.
  return (
    <ScreenErrorBoundary key={route.id}>
      <Suspense fallback={<ScreenSkeleton label={`Loading ${route.label}`} />}>
        <Screen />
      </Suspense>
    </ScreenErrorBoundary>
  );
}
