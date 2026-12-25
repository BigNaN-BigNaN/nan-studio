import { describe, expect, it } from 'vitest';
import { getDefaultUpdateOption, isOnlyUnstableAvailable, toUpdateHint } from './updateCheck.js';

describe('updateCheck view-model mapping [REL-U05] [REL-U06]', () => {
  it('[REL-U05] maps scenario 1 (1.3.8 -> stable 1.3.9999 recommended, unstable 1.4.8 optional)', () => {
    const hint = toUpdateHint({
      available: true,
      currentVersion: '1.3.8',
      currentIsStable: false,
      latestVersion: '1.3.9999',
      latestStableVersion: '1.3.9999',
      latestUnstableVersion: '1.4.8',
      recommendedVersion: '1.3.9999',
      availableVersions: [
        {
          version: '1.3.9999',
          stability: 'stable',
          isRecommended: true,
          updateCommand: 'npm install -g nan-studio@1.3.9999 --prefer-online',
        },
        {
          version: '1.4.8',
          stability: 'unstable',
          isRecommended: false,
          updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
        },
      ],
      autoAvailable: true,
      manualAvailable: true,
      canUpdate: true,
      runningTaskCount: 0,
      updating: false,
    });

    expect(hint).not.toBeNull();
    if (!hint) return;
    expect(hint.availableVersions).toHaveLength(2);
    expect(getDefaultUpdateOption(hint)?.version).toBe('1.3.9999');
    expect(getDefaultUpdateOption(hint)?.stability).toBe('stable');
    expect(isOnlyUnstableAvailable(hint)).toBe(false);
  });

  it('[REL-U05] suppresses hint on scenario 2 auto check (1.3.9999 vs 1.4.8) and surfaces on manual check', () => {
    const autoHint = toUpdateHint({
      available: false,
      currentVersion: '1.3.9999',
      currentIsStable: true,
      latestVersion: '1.3.9999',
      latestStableVersion: null,
      latestUnstableVersion: '1.4.8',
      recommendedVersion: '1.4.8',
      availableVersions: [
        {
          version: '1.4.8',
          stability: 'unstable',
          isRecommended: true,
          updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
        },
      ],
      autoAvailable: false,
      manualAvailable: true,
      canUpdate: false,
      runningTaskCount: 0,
      updating: false,
    });
    expect(autoHint).toBeNull();

    const manualHint = toUpdateHint({
      available: true,
      currentVersion: '1.3.9999',
      currentIsStable: true,
      latestVersion: '1.4.8',
      latestStableVersion: null,
      latestUnstableVersion: '1.4.8',
      recommendedVersion: '1.4.8',
      availableVersions: [
        {
          version: '1.4.8',
          stability: 'unstable',
          isRecommended: true,
          updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
        },
      ],
      autoAvailable: false,
      manualAvailable: true,
      canUpdate: true,
      runningTaskCount: 0,
      updating: false,
    });
    expect(manualHint).not.toBeNull();
    if (!manualHint) return;
    expect(getDefaultUpdateOption(manualHint)?.version).toBe('1.4.8');
    expect(isOnlyUnstableAvailable(manualHint)).toBe(true);
  });

  it('[REL-U05] maps scenario 3 (1.4.7 -> unstable 1.4.8 only) and scenario 4 (1.4.8 -> stable 1.4.9999 only)', () => {
    const scenario3 = toUpdateHint({
      available: true,
      currentVersion: '1.4.7',
      currentIsStable: false,
      latestVersion: '1.4.8',
      latestStableVersion: null,
      latestUnstableVersion: '1.4.8',
      recommendedVersion: '1.4.8',
      availableVersions: [
        {
          version: '1.4.8',
          stability: 'unstable',
          isRecommended: true,
          updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
        },
      ],
      canUpdate: true,
      runningTaskCount: 0,
      updating: false,
    });
    expect(scenario3).not.toBeNull();
    if (!scenario3) return;
    expect(scenario3.availableVersions).toHaveLength(1);
    expect(isOnlyUnstableAvailable(scenario3)).toBe(true);

    const scenario4 = toUpdateHint({
      available: true,
      currentVersion: '1.4.8',
      currentIsStable: false,
      latestVersion: '1.4.9999',
      latestStableVersion: '1.4.9999',
      latestUnstableVersion: null,
      recommendedVersion: '1.4.9999',
      availableVersions: [
        {
          version: '1.4.9999',
          stability: 'stable',
          isRecommended: true,
          updateCommand: 'npm install -g nan-studio@1.4.9999 --prefer-online',
        },
      ],
      canUpdate: true,
      runningTaskCount: 0,
      updating: false,
    });
    expect(scenario4).not.toBeNull();
    if (!scenario4) return;
    expect(getDefaultUpdateOption(scenario4)?.version).toBe('1.4.9999');
    expect(isOnlyUnstableAvailable(scenario4)).toBe(false);
  });

  it('[REL-U06] treats legacy payloads without stability metadata conservatively as unstable', () => {
    const legacyUnknown = toUpdateHint({
      available: true,
      currentVersion: '1.3.8',
      latestVersion: '1.4.8',
      canUpdate: true,
      updateCommand: 'npm install -g nan-studio@1.4.8 --prefer-online',
      runningTaskCount: 0,
      updating: false,
    });
    expect(legacyUnknown).not.toBeNull();
    if (!legacyUnknown) return;
    expect(legacyUnknown.availableVersions).toHaveLength(1);
    expect(legacyUnknown.latestStableVersion).toBeNull();
    expect(legacyUnknown.latestUnstableVersion).toBe('1.4.8');
    expect(getDefaultUpdateOption(legacyUnknown)?.stability).toBe('unstable');
    expect(isOnlyUnstableAvailable(legacyUnknown)).toBe(true);

    const legacyExplicitStable = toUpdateHint({
      available: true,
      currentVersion: '1.3.8',
      latestVersion: '1.3.9999',
      latestStableVersion: '1.3.9999',
      canUpdate: true,
      updateCommand: 'npm install -g nan-studio@1.3.9999 --prefer-online',
      runningTaskCount: 0,
      updating: false,
    });
    expect(legacyExplicitStable).not.toBeNull();
    if (!legacyExplicitStable) return;
    expect(getDefaultUpdateOption(legacyExplicitStable)?.stability).toBe('stable');
    expect(isOnlyUnstableAvailable(legacyExplicitStable)).toBe(false);
  });
});
