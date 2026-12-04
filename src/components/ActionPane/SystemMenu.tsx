// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 28/10/2026, 13:23:17
 * Dependents: components/ActionPane/index.tsx, components/World3D/DungeonExpeditionOverlay.tsx, components/World3D/World3DWrapper.tsx
 * Imports: 10 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useRef, useState, useEffect, useLayoutEffect, useCallback, useMemo } from 'react';
import { COMBAT_DIFFICULTY_LABEL } from '../../config/combatConfig';
import { DEFAULT_RULES_EDITION, RULES_EDITION_LABEL, type RulesEdition } from '../../config/rulesEdition';
import { DEFAULT_ALLOW_SAVE_SCUM, SAVE_SCUM_LABEL } from '../../config/saveScum';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Menu, X } from 'lucide-react';
import { Action } from '../../types';
import { canUseDevTools } from '../../utils/core';
import { ENV } from '../../config/env';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useKeyboardNavigation } from '../../hooks/useKeyboardNavigation';
import { ActionButton } from './ActionButton';
import { UI_ID } from '../../styles/uiIds';
// GG-378: shared button style and control roles.
import { BTN_FOCUS_VISIBLE } from '../../styles/buttonStyles';

// MENU1 — Semantic menu-item coloring.
// The shared ActionButton color-codes by action.type, producing an unrelated
// "rainbow" inside this dropdown (Discoveries=lime, Quests=blue, Dossiers=amber,
// Glossary=indigo, Party=green, Save=yellow…). In a vertical system menu those
// hues carry no meaning and compete for attention. We override them here with a
// consistent semantic system WITHOUT touching the shared ActionButton:
//   - navigation / neutral items  -> muted slate (btn-secondary look)
//   - persistence (Save/Auto-save) -> a single subtle "utility" accent
//   - destructive exit (Main Menu) -> red, the ONLY saturated color
//   - dev-only items               -> muted, clearly de-emphasised
// Tailwind utilities (passed via className) sit in the `utilities` layer, which
// wins over the `btn-*` `@layer components` classes ActionButton applies, so the
// last-applied className here re-colors the button without editing ActionButton.
const MENU_ITEM_NEUTRAL =
  'bg-gray-700 hover:bg-gray-600 text-gray-100 border border-gray-600 focus:ring-gray-500';
const MENU_ITEM_UTILITY =
  'bg-slate-600 hover:bg-slate-500 text-white border border-slate-500 focus:ring-slate-400';
const MENU_ITEM_DANGER =
  'bg-red-700 hover:bg-red-600 text-white border border-red-600 focus:ring-red-400';
const MENU_ITEM_DEV =
  'bg-gray-800 hover:bg-gray-700 text-gray-400 border border-gray-700 focus:ring-gray-600';
const MENU_VIEWPORT_GAP = 8;

/** Map an action to its semantic menu-item color classes. */
const menuItemColorFor = (action: Action): string => {
  switch (action.type) {
    case 'go_to_main_menu':
      return MENU_ITEM_DANGER; // destructive / exit — the only saturated hue
    case 'save_game':
    case 'toggle_auto_save':
    case 'cycle_combat_difficulty':
    case 'cycle_rules_edition':
      return MENU_ITEM_UTILITY; // persistence cluster
    case 'SET_DEV_MODE_ENABLED':
    case 'toggle_dev_menu':
      return MENU_ITEM_DEV; // de-emphasised dev affordances
    default:
      return MENU_ITEM_NEUTRAL; // navigation / journals — neutral
  }
};

interface SystemMenuProps {
  /** Header placement without the action pane separator and vertical spacing. */
  compact?: boolean;
  onAction: (action: Action) => void;
  disabled: boolean;
  unreadDiscoveryCount: number;
  hasNewRateLimitError: boolean;
  isDevModeEnabled: boolean;
  autoSaveEnabled: boolean;
  combatDifficulty?: 'easy' | 'normal' | 'hard';
  rulesEdition?: RulesEdition;
  /** Whether reloading a save rerolls the dice (agora-f821.63). */
  allowSaveScum?: boolean;
}

export const SystemMenu: React.FC<SystemMenuProps> = ({
  onAction,
  compact = false,
  disabled,
  unreadDiscoveryCount,
  hasNewRateLimitError,
  isDevModeEnabled,
  autoSaveEnabled,
  combatDifficulty = 'normal',
  rulesEdition = DEFAULT_RULES_EDITION,
  allowSaveScum = DEFAULT_ALLOW_SAVE_SCUM,
}) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [menuAnchorStyle, setMenuAnchorStyle] = useState<{
    right: number;
    bottom?: number;
    top?: number;
    maxHeight: number;
    maxWidth: number;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  // MENU3 — captured scroll positions of scrollable ancestors at open time, so
  // we can undo the browser's "scroll focused element into view" jump that
  // useFocusTrap triggers when it focuses the first dropdown item.
  const scrollSnapshotRef = useRef<{ el: Element; top: number; left: number }[]>([]);
  const windowScrollSnapshotRef = useRef({ x: 0, y: 0 });

  // Record the scrollTop/Left of every scrollable ancestor of the menu trigger.
  // Called right before the menu opens (and thus before the focus trap fires).
  const snapshotAncestorScroll = useCallback(() => {
    const snap: { el: Element; top: number; left: number }[] = [];
    windowScrollSnapshotRef.current = { x: window.scrollX, y: window.scrollY };
    let node: HTMLElement | null = triggerRef.current?.parentElement ?? null;
    while (node) {
      const style = window.getComputedStyle(node);
      const oy = style.overflowY;
      const ox = style.overflowX;
      const scrollable =
        /(auto|scroll|overlay)/.test(oy) || /(auto|scroll|overlay)/.test(ox);
      if (scrollable && (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) {
        snap.push({ el: node, top: node.scrollTop, left: node.scrollLeft });
      }
      node = node.parentElement;
    }
    scrollSnapshotRef.current = snap;
  }, []);

  const updateMenuAnchor = useCallback(() => {
    if (!triggerRef.current) return;

    const rect = triggerRef.current.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const top = Math.max(MENU_VIEWPORT_GAP, Math.min(viewportHeight - MENU_VIEWPORT_GAP, rect.bottom + MENU_VIEWPORT_GAP));
    const bottom = Math.max(MENU_VIEWPORT_GAP, Math.min(viewportHeight - MENU_VIEWPORT_GAP, viewportHeight - rect.top + MENU_VIEWPORT_GAP));
    const availableAbove = Math.max(0, viewportHeight - bottom - MENU_VIEWPORT_GAP);
    const availableBelow = Math.max(0, viewportHeight - top - MENU_VIEWPORT_GAP);
    // Bottom HUD menus keep opening upward. A top atlas trigger needs the
    // space below it; inventing 160px above the viewport hid Save and Exit.
    const opensBelow = availableAbove < 160 && availableBelow > availableAbove;
    const maxWidth = Math.max(0, window.innerWidth - MENU_VIEWPORT_GAP * 2);
    const menuWidth = Math.min(focusTrapRef.current?.offsetWidth || 224, maxWidth);

    // The dropdown portals to the document root so root-level widgets like
    // Party Chat cannot cover it. Anchor it to the rendered trigger instead of
    // relying on parent stacking contexts that differ across layouts.
    setMenuAnchorStyle({
      right: Math.min(Math.max(MENU_VIEWPORT_GAP, window.innerWidth - rect.right),
        Math.max(MENU_VIEWPORT_GAP, window.innerWidth - menuWidth - MENU_VIEWPORT_GAP)),
      ...(opensBelow ? {top} : {bottom}),
      maxHeight: opensBelow ? availableBelow : availableAbove,
      maxWidth,
    });
  }, []);

  const restoreCapturedScroll = useCallback(() => {
    for (const { el, top, left } of scrollSnapshotRef.current) {
      if (el.scrollTop !== top) el.scrollTop = top;
      if (el.scrollLeft !== left) el.scrollLeft = left;
    }
    const { x, y } = windowScrollSnapshotRef.current;
    if (window.scrollX !== x || window.scrollY !== y) {
      window.scrollTo(x, y);
    }
  }, []);

  // After the dropdown mounts and the focus trap has moved focus (which can
  // scroll the left HUD column and push the date/weather header out of view),
  // restore the captured scroll positions so the header stays put and the
  // dropdown stays anchored to its button.
  useLayoutEffect(() => {
    if (!isMenuOpen) return;
    updateMenuAnchor();
    // Restore now and once more next frame: useFocusTrap focuses on its own
    // effect (synchronously) and the browser may also adjust scroll async.
    restoreCapturedScroll();
    const raf = requestAnimationFrame(restoreCapturedScroll);
    return () => cancelAnimationFrame(raf);
  }, [isMenuOpen, restoreCapturedScroll, updateMenuAnchor]);

  useEffect(() => {
    if (!isMenuOpen) return;

    const previousBodyOverflow = document.body.style.overflow;
    const previousRootOverscroll = document.documentElement.style.overscrollBehavior;
    // The system menu is a fixed popover, but on phones the wheel/touch scroll
    // was moving the play page underneath it and leaving the menu anchored
    // partly offscreen. Keep page scroll locked while the dropdown owns focus;
    // the dropdown itself remains independently scrollable.
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'contain';
    window.addEventListener('resize', updateMenuAnchor);
    window.addEventListener('scroll', updateMenuAnchor, true);

    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overscrollBehavior = previousRootOverscroll;
      window.removeEventListener('resize', updateMenuAnchor);
      window.removeEventListener('scroll', updateMenuAnchor, true);
    };
  }, [isMenuOpen, updateMenuAnchor]);

  const handleToggleMenu = useCallback(() => {
    setIsMenuOpen((open) => {
      if (!open) {
        snapshotAncestorScroll();
        updateMenuAnchor();
      }
      return !open;
    });
  }, [snapshotAncestorScroll, updateMenuAnchor]);

  const handleCloseMenu = () => {
    setIsMenuOpen(false);
    // Restore focus to trigger button
    if (triggerRef.current) {
      triggerRef.current.focus();
    }
  };

  const focusTrapRef = useFocusTrap<HTMLDivElement>(isMenuOpen, handleCloseMenu);

  useEffect(() => {
    if (!isMenuOpen) return;
    // useFocusTrap is declared just above this effect, so this post-open pass
    // runs after it focuses the first menu item and can undo the page-level
    // scroll jump that strands phone users below the play controls.
    restoreCapturedScroll();
    const raf = requestAnimationFrame(restoreCapturedScroll);
    const timeout = window.setTimeout(restoreCapturedScroll, 0);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timeout);
    };
  }, [isMenuOpen, restoreCapturedScroll]);

  // RALPH: Logic Extraction.
  // Uses the centralized keyboard nav hook to handle ArrowUp/ArrowDown within the menu.
  const { handleKeyDown: handleMenuKeyDown } = useKeyboardNavigation({
    containerRef: focusTrapRef,
    orientation: 'vertical',
    onClose: handleCloseMenu
  });

  const systemMenuActions = useMemo(
    () => [
      // RALPH: Functional Grouping.
      // Top section: Gameplay Logs & Journaling.
      { action: { type: 'TOGGLE_DISCOVERY_LOG', label: 'Discoveries' }, badgeCount: unreadDiscoveryCount },
      { action: { type: 'TOGGLE_QUEST_LOG', label: 'Quests' } },
      { action: { type: 'TOGGLE_LOGBOOK', label: 'Dossiers' } },
      { action: { type: 'TOGGLE_GLOSSARY_VISIBILITY', label: 'Glossary' } },
      { action: { type: 'toggle_party_overlay', label: 'Party' } },
      { action: { type: 'TOGGLE_COMMERCE_DESK', label: 'Commerce' } },
      { action: { type: 'TOGGLE_GAME_GUIDE', label: 'Game Guide' } },

      // Middle section: Persistence (Save/Quit).
      { action: { type: 'save_game', label: 'Save Game' } },
      { action: { type: 'toggle_auto_save', label: `Auto-save: ${autoSaveEnabled ? 'On' : 'Off'}` } },
      { action: { type: 'cycle_combat_difficulty', label: `Enemy pace: ${COMBAT_DIFFICULTY_LABEL[combatDifficulty]}` } },
      { action: { type: 'cycle_rules_edition', label: `Rules: ${RULES_EDITION_LABEL[rulesEdition]}` } },
      { action: { type: 'toggle_save_scum', label: `Save-scum: ${allowSaveScum ? SAVE_SCUM_LABEL.on : SAVE_SCUM_LABEL.off}` } },
      { action: { type: 'go_to_main_menu', label: 'Main Menu' } },

      // MENU2 — Hide the player-facing "Enable Dev Mode" item.
      // `canUseDevTools()` is hardcoded to `true` (permissions.ts forces it on
      // "for testing"), so it leaked into the shipped player menu. Gate on the
      // build-time dev flag `ENV.VITE_ENABLE_DEV_TOOLS` (falls back to
      // `import.meta.env.DEV`, i.e. false in a production build) so the toggle
      // only appears in dev/internal builds — and keep the permission check too.
      ENV.VITE_ENABLE_DEV_TOOLS && canUseDevTools()
        ? { action: { type: 'SET_DEV_MODE_ENABLED', label: isDevModeEnabled ? 'Disable Dev Mode' : 'Enable Dev Mode', payload: { enabled: !isDevModeEnabled } } }
        : null,

      // Dev Feature Buttons
      isDevModeEnabled
        ? { action: { type: 'toggle_dev_menu', label: 'Dev Menu' }, hasNotification: hasNewRateLimitError }
        : null,
    ].filter(Boolean) as { action: Action; badgeCount?: number; hasNotification?: boolean }[],
    [unreadDiscoveryCount, hasNewRateLimitError, isDevModeEnabled, autoSaveEnabled, combatDifficulty, rulesEdition, allowSaveScum],
  );

  // Close menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      // Check if click is outside the entire menu container (trigger + dropdown)
      const target = event.target as Node;
      const clickedTrigger = menuContainerRef.current?.contains(target);
      const clickedDropdown = focusTrapRef.current?.contains(target);
      if (!clickedTrigger && !clickedDropdown) {
        setIsMenuOpen(false);
      }
    };

    // Only attach listener when menu is open
    if (isMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [focusTrapRef, isMenuOpen]);

  return (
    <div
      id={UI_ID.SYSTEM_MENU}
      data-testid={UI_ID.SYSTEM_MENU}
      className={`${compact ? '' : 'mt-6 border-t border-gray-700 pt-4'} flex justify-end relative ${isMenuOpen ? 'z-[var(--z-index-content-overlay-top)]' : 'z-auto'}`}
      ref={menuContainerRef}
    >
      <button
        ref={triggerRef}
        onClick={handleToggleMenu}
        disabled={disabled}
        className={`${BTN_FOCUS_VISIBLE} flex min-h-11 items-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg shadow transition-colors`}
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
      >
        {isMenuOpen ? <X size={20} /> : <Menu size={20} />}
        <span>Menu</span>
        {(unreadDiscoveryCount > 0 || hasNewRateLimitError) && (
          <span className="absolute -top-1 -right-1 h-3 w-3 rounded-full bg-red-500 border-2 border-gray-800 animate-pulse"></span>
        )}
      </button>

      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {isMenuOpen && menuAnchorStyle && (
            <motion.div
              ref={focusTrapRef}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              transition={{ duration: 0.15 }}
              style={menuAnchorStyle}
              className="fixed flex w-56 flex-col gap-1 overflow-y-auto rounded-lg border border-gray-600 bg-gray-800 p-2 shadow-xl z-[var(--z-index-content-overlay-top)] custom-scrollbar"
              role="menu"
              onKeyDown={handleMenuKeyDown}
            >
              {systemMenuActions.map(({ action, badgeCount, hasNotification }, idx) => (
                <React.Fragment key={`${action.type}-${idx}`}>
                  {idx === 7 && <div className="h-px bg-gray-600 my-1" aria-hidden="true"></div>}
                  <ActionButton
                    className={`!h-11 w-full !px-4 !py-2 text-left !text-base ${menuItemColorFor(action)}`}
                    action={action}
                    onClick={(a) => {
                      onAction(a);
                      handleCloseMenu();
                    }}
                    disabled={disabled}
                    badgeCount={badgeCount}
                    hasNotification={hasNotification}
                    role="menuitem"
                    tabIndex={0}
                    style={{ minHeight: 44 }}
                  />
                </React.Fragment>
              ))}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
};
