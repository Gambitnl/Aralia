import React, { useContext, useEffect, useRef } from 'react';
import SpellContext from '../../context/SpellContext';
import GlossaryContext from '../../context/GlossaryContext';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { markLoadPhase } from '../../devtools/perf/loadFreezeTracker';

interface DataLoaderGateProps {
  children: React.ReactNode;
}

/**
 * A gate that blocks rendering of its children until core data (spells, glossary)
 * has been fully loaded into their respective contexts.
 * This is used to ensure the game or character creator doesn't crash on missing data,
 * without blocking the initial Main Menu load.
 */
export const DataLoaderGate: React.FC<DataLoaderGateProps> = ({ children }) => {
  const spellData = useContext(SpellContext);
  const glossaryData = useContext(GlossaryContext);
  const ready = spellData !== null && glossaryData !== null;
  const lastStateRef = useRef<'init' | 'loading' | 'ready'>('init');

  useEffect(() => {
    const nextState = ready ? 'ready' : 'loading';
    if (lastStateRef.current === nextState) return;
    lastStateRef.current = nextState;
    markLoadPhase(ready ? 'Game data ready' : 'Game data loading');
  }, [ready]);

  if (!ready) {
    return <LoadingSpinner message="Loading ancient archives..." />;
  }

  return <>{children}</>;
};
