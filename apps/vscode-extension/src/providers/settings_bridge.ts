import { SETTING_KEYS, SETTING_SPECS, SettingKey, SettingScope, SettingState, SettingValue, isSettingKey, settingValueProblem } from '@comu/ui-state';

/** The part of a VS Code WorkspaceConfiguration this needs, so it can be tested without VS Code. */
export interface InspectableConfiguration {
    inspect<T>(section: string): { defaultValue?: T; globalValue?: T; workspaceValue?: T } | undefined;
}

/**
 * Every COMU setting as the settings view shows it: what applies, the default, and what the user
 * and the workspace set. A workspace value wins over the user's, as VS Code applies them.
 */
export function readSettings(config: InspectableConfiguration): SettingState[] {
    return SETTING_KEYS.map(key => {
        const inspected = config.inspect<SettingValue>(key);
        const defaultValue = (inspected?.defaultValue ?? SETTING_SPECS[key].default) as SettingValue;
        const user = inspected?.globalValue;
        const workspace = inspected?.workspaceValue;
        return {
            key,
            value: workspace ?? user ?? defaultValue,
            defaultValue,
            ...(user !== undefined ? { user } : {}),
            ...(workspace !== undefined ? { workspace } : {})
        };
    });
}

export type SettingUpdate = { key: SettingKey; scope: SettingScope; value: SettingValue | undefined };

/**
 * Checks a change the panel asked for. Only COMU's own settings, only those the panel may write,
 * only at a scope that exists, and only a value of the setting's shape: anything else is refused
 * with a reason, and nothing is written.
 */
export function checkSettingUpdate(message: { key?: unknown; scope?: unknown; value?: unknown }, hasWorkspace: boolean): SettingUpdate | { error: string } {
    const { key, scope, value } = message;
    if (!isSettingKey(key)) return { error: `COMU has no setting called ${String(key)}.` };
    if (!SETTING_SPECS[key].panelEditable) return { error: `comu.${key} is changed in the settings file, not from the panel.` };
    if (scope !== 'user' && scope !== 'workspace') return { error: 'A setting is saved for you or for this workspace.' };
    if (scope === 'workspace' && !hasWorkspace) return { error: 'Open a folder to save settings for a workspace.' };
    if (value === undefined) return { key, scope, value: undefined };
    const normalised = typeof value === 'string' ? value.trim() : value;
    const problem = settingValueProblem(key, normalised);
    if (problem) return { error: `comu.${key}: ${problem}` };
    return { key, scope, value: normalised as SettingValue };
}
