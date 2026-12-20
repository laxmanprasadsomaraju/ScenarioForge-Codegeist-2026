import { NotAvailableYet } from '../components/NotAvailableYet';
import { PageHeader } from '../components/PageHeader';
import { useFeatureSlots } from '../lib/features';
import { useRouter } from '../lib/router';

/**
 * Drift (route id `drift`): whether runbooks and changes have moved apart since
 * they were last checked. The screen body is a feature slot; until a component
 * is mounted there, it says the feature is not available and points at the
 * readiness check, which answers the same question for one change today.
 */
export function DriftPage() {
  const { drift: Drift } = useFeatureSlots();
  const { navigate } = useRouter();
  return (
    <>
      <PageHeader
        title="Drift"
        lead="Whether recovery runbooks still match the changes they were checked against."
        help={{ guide: 'rehearsal-drift', label: 'Help for Drift' }}
      />
      {Drift ? (
        <Drift />
      ) : (
        <NotAvailableYet
          id="drift-unavailable-title"
          title="Drift monitoring is not in this version"
          alternative={{ label: 'Run a readiness check', onClick: () => navigate('readiness') }}
        >
          <p>
            Nothing is being monitored, and no drift figures are shown. To see which runbook steps
            one change may break today, run a readiness check on it.
          </p>
        </NotAvailableYet>
      )}
    </>
  );
}
