import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorldBuildFailureDetails } from '../PublicTownArrivalRefusal';

afterEach(cleanup);

it('explains an exact public arrival refusal and exits only if explicitly requested', () => {
  const onReturnToMainMenu = vi.fn();
  render(<WorldBuildFailureDetails error={{ kind: 'public-town-arrival-refused' }} onReturnToMainMenu={onReturnToMainMenu} />);
  expect(screen.getByRole('alert')).toHaveTextContent('No entry position was placed.');
  expect(screen.queryByText('The world could not be built.')).not.toBeInTheDocument();
  expect(onReturnToMainMenu).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Return to Main Menu' }));
  expect(onReturnToMainMenu).toHaveBeenCalledTimes(1);
});

it.each(['A companion could not reach the journey arrival point.', 'No clear public arrival fits a different error.'])(
  'does not classify a different generation or journey failure from its wording: %s', (error) => {
    const onReturnToMainMenu = vi.fn();
    render(<WorldBuildFailureDetails error={error} onReturnToMainMenu={onReturnToMainMenu} />);
    expect(screen.getByText('The world could not be built.')).toBeInTheDocument();
    expect(screen.getByText(error)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Return to Main Menu' })).not.toBeInTheDocument();
    expect(onReturnToMainMenu).not.toHaveBeenCalled();
  },
);
