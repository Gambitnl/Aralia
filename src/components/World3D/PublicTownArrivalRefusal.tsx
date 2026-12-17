import { Button } from '../ui/Button';

/** The arrival matcher refused placement, not world generation. */
export type PublicTownArrivalRefusal = { kind: 'public-town-arrival-refused' };

export function WorldBuildFailureDetails({ error, onReturnToMainMenu }: {
  error: string | PublicTownArrivalRefusal;
  onReturnToMainMenu: () => void;
}) {
  if (typeof error === 'string') return <>
    <div style={{ fontWeight: 700 }}>The world could not be built.</div>
    <div style={{ opacity: 0.85 }}>{error}</div>
  </>;

  return <>
    <div role="alert">
      <div style={{ fontWeight: 700 }}>The group could not enter this town.</div>
      <div style={{ opacity: 0.85 }}>No clear public arrival spot fits the group. No entry position was placed.</div>
    </div>
    <Button onClick={onReturnToMainMenu}>Return to Main Menu</Button>
  </>;
}
