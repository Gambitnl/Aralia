/**
 * Tests end-to-end state and reducer wiring for OrganizationDashboard (GG-695).
 *
 * Verifies:
 * 1. TOGGLE_ORGANIZATION_DASHBOARD flips visibility and closes DevMenu.
 * 2. UPDATE_ORGANIZATION stores the updated organization and tracks activeOrganizationId.
 */
import { describe, expect, it } from 'vitest';
import { uiReducer } from '../../../state/reducers/uiReducer';
import { createOrganization, recruitMember } from '../../../services/organizationService';
import type { GameState } from '../../../types';

describe('OrganizationDashboard state wiring (GG-695)', () => {
  it('toggles isOrganizationDashboardVisible and closes DevMenu', () => {
    const base = {
      isOrganizationDashboardVisible: false,
      isDevMenuVisible: true,
    } as GameState;

    const opened = uiReducer(base, { type: 'TOGGLE_ORGANIZATION_DASHBOARD' });
    expect(opened.isOrganizationDashboardVisible).toBe(true);
    expect(opened.isDevMenuVisible).toBe(false);

    const closed = uiReducer({ ...base, ...opened }, { type: 'TOGGLE_ORGANIZATION_DASHBOARD' });
    expect(closed.isOrganizationDashboardVisible).toBe(false);
  });

  it('persists updated organization state and activeOrganizationId via UPDATE_ORGANIZATION', () => {
    const guild = createOrganization('Silver Dawn', 'guild', 'player');
    const recruited = recruitMember(guild, 'Maren', 'Rogue', 1);

    const base = {
      organizations: {},
      activeOrganizationId: null,
    } as unknown as GameState;

    const updated = uiReducer(base, {
      type: 'UPDATE_ORGANIZATION',
      payload: recruited,
    });

    expect(updated.activeOrganizationId).toBe(recruited.id);
    expect(updated.organizations?.[recruited.id]?.members).toHaveLength(1);
    expect(updated.organizations?.[recruited.id]?.members[0].name).toBe('Maren');
  });
});
