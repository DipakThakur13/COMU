import { useEffect, useMemo, useState } from "react";
import type { ProviderConfig, ProviderTestResult } from "@comu/protocol";
import type { PanelHostCommand, SettingKey, SettingScope, SettingState, SettingValue } from "@comu/ui-state";
import { Button, EmptyState, Icon, Skeleton, StatusPill } from "../primitives/index.js";
import { ProviderCard, toneFor } from "./ProviderCard.js";
import { CATEGORIES, Category, CategoryId, SETTING_COPY, categoryOf, categorySummary, settingOf } from "./catalog.js";
import { SettingRow } from "./controls.js";
import styles from "./settings.module.css";

export interface SettingsViewProps {
  providers: ProviderConfig[];
  testResults: Record<string, ProviderTestResult>;
  testing: string | undefined;
  /** Provider the host deep-linked to, if any: the view opens on its page. */
  target?: string;
  onClose: () => void;
  onSave: (providerId: string, key: string, endpoint?: string) => void;
  onRemove: (providerId: string) => void;
  onTest: (providerId: string, key?: string, endpoint?: string) => void;
  /** Where the view is; kept by the caller so a deep link can set it. Local when omitted. */
  route?: string;
  onRoute?: (route: string) => void;
  /** Every COMU setting, as the host last reported it. */
  config?: { settings: SettingState[]; hasWorkspace: boolean };
  scope?: SettingScope;
  onScope?: (scope: SettingScope) => void;
  onUpdateSetting?: (key: SettingKey, scope: SettingScope, value?: SettingValue) => void;
  onOpenSettingsFile?: (scope: SettingScope) => void;
  onHostCommand?: (command: PanelHostCommand) => void;
}

type Route = { kind: "home" } | { kind: "category"; category: Category } | { kind: "provider"; provider?: ProviderConfig; id: string };

function parseRoute(route: string, providers: ProviderConfig[]): Route {
  if (route.startsWith("provider:")) {
    const id = route.slice("provider:".length);
    return { kind: "provider", id, provider: providers.find(p => p.providerId === id) };
  }
  const category = CATEGORIES.find(c => c.id === route);
  return category ? { kind: "category", category } : { kind: "home" };
}

const MODELS = CATEGORIES.find(c => c.id === "models")!;

/**
 * Settings, in levels: a home with every category and what it is set to, a page per category, and
 * a page per provider under Models & providers. A breadcrumb says where you are; Back and Esc go up
 * one level, and Esc at the top closes. Every setting is saved for you (user) or for this workspace,
 * chosen once at the top, and each row says when the other scope decides what applies. In a wide
 * panel the categories stay in a rail beside the page.
 */
export function SettingsView(props: SettingsViewProps) {
  const { providers, testResults, testing, target, onClose, onSave, onRemove, onTest, config } = props;
  const [localRoute, setLocalRoute] = useState(target ? `provider:${target}` : "home");
  const routeText = props.route ?? localRoute;
  const go = props.onRoute ?? setLocalRoute;
  const [localScope, setLocalScope] = useState<SettingScope>("user");
  const scope = props.scope ?? localScope;
  const setScope = props.onScope ?? setLocalScope;
  const [query, setQuery] = useState("");
  const route = parseRoute(routeText, providers);

  const up = () => go(route.kind === "provider" ? "models" : "home");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (route.kind === "home") onClose();
      else up();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const update = (key: SettingKey, at: SettingScope, value?: SettingValue) => props.onUpdateSetting?.(key, at, value);
  const rowProps = { scope, providers, onUpdate: update, onOpenFile: props.onOpenSettingsFile };
  const pageTitle = route.kind === "home" ? "Settings" : route.kind === "category" ? route.category.title : route.provider?.displayName ?? route.id;

  return (
    <div className={styles.view}>
      <header className={styles.header}>
        {route.kind === "home" ? (
          <span className={styles.headerMark} aria-hidden="true">
            <Icon name="settings" size={13} />
          </span>
        ) : (
          <button type="button" className={styles.headerButton} aria-label="Back" title="Back (Esc)" onClick={up}>
            <Icon name="back" size={14} />
          </button>
        )}
        <nav className={styles.crumbs} aria-label="Breadcrumb">
          <ol>
            {route.kind !== "home" ? (
              <li>
                <button type="button" className={styles.crumb} onClick={() => go("home")}>
                  Settings
                </button>
              </li>
            ) : null}
            {route.kind === "provider" ? (
              <li>
                <button type="button" className={styles.crumb} onClick={() => go("models")}>
                  {MODELS.title}
                </button>
              </li>
            ) : null}
            <li aria-current="page">
              <h2 className={styles.title}>{pageTitle}</h2>
            </li>
          </ol>
        </nav>
        <button type="button" className={styles.headerButton} aria-label="Close settings" title="Close settings" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>

      {route.kind !== "provider" ? <ScopeBar scope={scope} onScope={setScope} hasWorkspace={config?.hasWorkspace ?? false} /> : null}

      <div className={styles.body}>
        {route.kind !== "home" ? (
          <nav className={styles.rail} aria-label="Settings categories">
            {CATEGORIES.map(c => {
              const current = (route.kind === "category" && route.category.id === c.id) || (route.kind === "provider" && c.id === "models");
              return (
                <button key={c.id} type="button" className={styles.railItem} aria-current={current ? "page" : undefined} onClick={() => go(c.id)}>
                  <Icon name={c.icon} size={13} />
                  <span>{c.title}</span>
                </button>
              );
            })}
          </nav>
        ) : null}

        <main className={styles.page}>
          {route.kind === "home" ? (
            <Home query={query} onQuery={setQuery} config={config} providers={providers} go={go} rowProps={rowProps} onOpenFile={props.onOpenSettingsFile} />
          ) : route.kind === "provider" ? (
            route.provider ? (
              <ProviderCard
                provider={route.provider}
                testResult={testResults[route.provider.providerId]}
                testing={testing === route.provider.providerId}
                highlighted={target === route.provider.providerId}
                onSave={(key, endpoint) => onSave(route.provider!.providerId, key, endpoint)}
                onRemove={() => onRemove(route.provider!.providerId)}
                onTest={(key, endpoint) => onTest(route.provider!.providerId, key, endpoint)}
              />
            ) : (
              <EmptyState icon="settings" title="Provider not found">
                The runtime has not reported a provider called {route.id}.
              </EmptyState>
            )
          ) : (
            <CategoryPage
              category={route.category}
              config={config}
              providers={providers}
              rowProps={rowProps}
              testResults={testResults}
              go={go}
              onHostCommand={props.onHostCommand}
              onOpenFile={props.onOpenSettingsFile}
              scope={scope}
            />
          )}
        </main>
      </div>
    </div>
  );
}

function ScopeBar({ scope, onScope, hasWorkspace }: { scope: SettingScope; onScope: (scope: SettingScope) => void; hasWorkspace: boolean }) {
  return (
    <div className={styles.scopeBar}>
      <div className={styles.scopeSwitch} role="radiogroup" aria-label="Save settings for">
        <button type="button" role="radio" aria-checked={scope === "user"} className={styles.scopeOption} onClick={() => onScope("user")}>
          <Icon name="file" size={11} />
          User
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={scope === "workspace"}
          className={styles.scopeOption}
          disabled={!hasWorkspace}
          title={hasWorkspace ? undefined : "Open a folder to save settings for a workspace"}
          onClick={() => onScope("workspace")}
        >
          <Icon name="folder" size={11} />
          Workspace
        </button>
      </div>
      <p className={styles.scopeHint}>{scope === "user" ? "Applies in every folder you open." : "Applies in this folder only, over your user settings."}</p>
    </div>
  );
}

type RowProps = Omit<React.ComponentProps<typeof SettingRow>, "setting">;

function Home({
  query,
  onQuery,
  config,
  providers,
  go,
  rowProps,
  onOpenFile
}: {
  query: string;
  onQuery: (q: string) => void;
  config?: { settings: SettingState[]; hasWorkspace: boolean };
  providers: ProviderConfig[];
  go: (route: string) => void;
  rowProps: RowProps;
  onOpenFile?: (scope: SettingScope) => void;
}) {
  const q = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!q) return undefined;
    const settings = (config?.settings ?? []).filter(s => {
      const copy = SETTING_COPY[s.key];
      return `${copy.label} ${copy.description} ${categoryOf(s.key).title} comu.${s.key}`.toLowerCase().includes(q);
    });
    const matchingProviders = providers.filter(p => `${p.displayName} ${p.models.map(m => m.name).join(" ")}`.toLowerCase().includes(q));
    return { settings, providers: matchingProviders };
  }, [q, config, providers]);

  return (
    <>
      <label className={styles.search}>
        <Icon name="search" size={13} />
        <input type="search" aria-label="Search settings" placeholder="Search settings" value={query} onChange={event => onQuery(event.target.value)} spellCheck={false} />
      </label>

      {results ? (
        results.settings.length === 0 && results.providers.length === 0 ? (
          <p className={styles.nothing}>No setting matches “{query.trim()}”.</p>
        ) : (
          <>
            {results.providers.length > 0 ? (
              <section className={styles.group} aria-label="Providers">
                <h3 className={styles.groupTitle}>Providers</h3>
                <ProviderList providers={results.providers} go={go} />
              </section>
            ) : null}
            {CATEGORIES.map(c => {
              const rows = results.settings.filter(s => c.keys.includes(s.key));
              if (rows.length === 0) return null;
              return (
                <section key={c.id} className={styles.group} aria-label={c.title}>
                  <button type="button" className={styles.groupLink} onClick={() => go(c.id)}>
                    {c.title}
                    <Icon name="chevronRight" size={11} />
                  </button>
                  <div className={styles.rows}>
                    {rows.map(s => (
                      <SettingRow key={s.key} setting={s} highlight={query} {...rowProps} />
                    ))}
                  </div>
                </section>
              );
            })}
          </>
        )
      ) : (
        <>
          <ul className={styles.categories}>
            {CATEGORIES.map(c => (
              <li key={c.id}>
                <button type="button" className={styles.category} onClick={() => go(c.id)}>
                  <span className={styles.categoryIcon}>
                    <Icon name={c.icon} size={14} />
                  </span>
                  <span className={styles.categoryText}>
                    <span className={styles.categoryTitle}>{c.title}</span>
                    <span className={styles.categorySummary}>{categorySummary(c.id, config, providers) || c.blurb}</span>
                  </span>
                  <Icon name="chevronRight" size={12} className={styles.categoryChevron} />
                </button>
              </li>
            ))}
          </ul>
          {onOpenFile ? (
            <p className={styles.footnote}>
              These are VS Code settings, saved as <code>comu.*</code> in{" "}
              <button type="button" className={styles.inlineLink} onClick={() => onOpenFile("user")}>
                your settings file
              </button>
              {config?.hasWorkspace ? (
                <>
                  {" "}
                  or{" "}
                  <button type="button" className={styles.inlineLink} onClick={() => onOpenFile("workspace")}>
                    the workspace&rsquo;s
                  </button>
                </>
              ) : null}
              .
            </p>
          ) : null}
        </>
      )}
    </>
  );
}

function ProviderList({ providers, go, testResults }: { providers: ProviderConfig[]; go: (route: string) => void; testResults?: Record<string, ProviderTestResult> }) {
  // Usable first: "which model can I use right now" is the common visit.
  const ready = providers.filter(p => p.hasCredential || p.isLocal);
  const rest = providers.filter(p => !(p.hasCredential || p.isLocal));
  return (
    <ul className={styles.list}>
      {[...ready, ...rest].map(p => {
        const status = testResults?.[p.providerId]?.status ?? p.status;
        const { tone, label } = toneFor(status as ProviderConfig["status"]);
        return (
          <li key={p.providerId}>
            <button type="button" className={styles.listItem} onClick={() => go(`provider:${p.providerId}`)} aria-label={`${p.displayName}: ${label}`}>
              <span className={styles.listText}>
                <span className={styles.listTitle}>{p.displayName}</span>
                <span className={styles.listMeta}>
                  {p.isLocal ? "Local" : "Cloud"} · {p.models.length === 1 ? "1 model" : `${p.models.length} models`}
                </span>
              </span>
              <StatusPill tone={tone}>{label}</StatusPill>
              <Icon name="chevronRight" size={12} className={styles.categoryChevron} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function CategoryPage({
  category,
  config,
  providers,
  rowProps,
  testResults,
  go,
  onHostCommand,
  onOpenFile,
  scope
}: {
  category: Category;
  config?: { settings: SettingState[]; hasWorkspace: boolean };
  providers: ProviderConfig[];
  rowProps: RowProps;
  testResults: Record<string, ProviderTestResult>;
  go: (route: string) => void;
  onHostCommand?: (command: PanelHostCommand) => void;
  onOpenFile?: (scope: SettingScope) => void;
  scope: SettingScope;
}) {
  const rows = (keys: SettingKey[]) =>
    config ? (
      <div className={styles.rows}>
        {keys.map(key => {
          const setting = settingOf(config, key);
          return setting ? <SettingRow key={key} setting={setting} {...rowProps} /> : null;
        })}
      </div>
    ) : (
      <div className={styles.rows} aria-busy="true">
        {keys.map(key => (
          <div key={key} className={styles.row}>
            <Skeleton width="45%" />
            <Skeleton width="80%" height={10} />
          </div>
        ))}
      </div>
    );

  return (
    <>
      <p className={styles.pageIntro}>{category.blurb}.</p>
      {category.id === "models" ? (
        <>
          <section className={styles.group} aria-labelledby="settings-default-model">
            <h3 className={styles.groupTitle} id="settings-default-model">
              Starting model
            </h3>
            {rows(["defaultModel"])}
          </section>
          <section className={styles.group} aria-labelledby="settings-providers">
            <h3 className={styles.groupTitle} id="settings-providers">
              Providers
            </h3>
            <p className={styles.groupNote}>COMU does not resell inference. Keys stay in the operating system keychain and are the same in every workspace.</p>
            {providers.length === 0 ? (
              <EmptyState icon="settings" title="No providers available">
                The runtime has not reported a provider catalogue yet.
              </EmptyState>
            ) : (
              <ProviderList providers={providers} go={go} testResults={testResults} />
            )}
          </section>
        </>
      ) : category.id === "mcp" ? (
        <McpPage config={config} onHostCommand={onHostCommand} onOpenFile={onOpenFile} scope={scope} />
      ) : category.id === "advanced" ? (
        <>
          {rows(category.keys)}
          {onOpenFile ? (
            <section className={styles.group} aria-labelledby="settings-files">
              <h3 className={styles.groupTitle} id="settings-files">
                Settings files
              </h3>
              <div className={styles.actions}>
                <Button variant="secondary" small icon="file" onClick={() => onOpenFile("user")}>
                  User settings file
                </Button>
                <Button variant="secondary" small icon="folder" disabled={!config?.hasWorkspace} onClick={() => onOpenFile("workspace")}>
                  Workspace settings file
                </Button>
              </div>
            </section>
          ) : null}
        </>
      ) : (
        rows(category.keys)
      )}
    </>
  );
}

function describeServer(definition: unknown): string {
  if (!definition || typeof definition !== "object") return "Not a server definition";
  const d = definition as { command?: unknown; args?: unknown; url?: unknown; type?: unknown };
  if (typeof d.url === "string") return d.url;
  if (typeof d.command === "string") return [d.command, ...(Array.isArray(d.args) ? d.args.map(String) : [])].join(" ");
  return "No command or url";
}

function McpPage({
  config,
  onHostCommand,
  onOpenFile,
  scope
}: {
  config?: { settings: SettingState[]; hasWorkspace: boolean };
  onHostCommand?: (command: PanelHostCommand) => void;
  onOpenFile?: (scope: SettingScope) => void;
  scope: SettingScope;
}) {
  const setting = settingOf(config, "mcp.servers");
  const servers = [
    ...Object.entries((setting?.user as Record<string, unknown> | undefined) ?? {}).map(([name, d]) => ({ name, d, from: "User" as const })),
    ...Object.entries((setting?.workspace as Record<string, unknown> | undefined) ?? {}).map(([name, d]) => ({ name, d, from: "Workspace" as const }))
  ];
  return (
    <>
      <section className={styles.group} aria-labelledby="settings-mcp-servers">
        <h3 className={styles.groupTitle} id="settings-mcp-servers">
          In settings
        </h3>
        <p className={styles.groupNote}>{SETTING_COPY["mcp.servers"].description}</p>
        {!config ? (
          <Skeleton height={40} />
        ) : servers.length === 0 ? (
          <p className={styles.nothing}>No servers in your settings. Servers in .mcp.json or .vscode/mcp.json are listed under Servers and status.</p>
        ) : (
          <ul className={styles.list}>
            {servers.map(s => (
              <li key={`${s.from}:${s.name}`} className={styles.listItem} data-static>
                <span className={styles.listText}>
                  <span className={styles.listTitle}>{s.name}</span>
                  <code className={styles.listCode}>{describeServer(s.d)}</code>
                </span>
                <span className={styles.scopeTag} data-scope={s.from}>
                  {s.from}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className={styles.actions}>
        {onHostCommand ? (
          <>
            <Button variant="secondary" small icon="worker" onClick={() => onHostCommand("comu.mcp.showServers")}>
              Servers and status
            </Button>
            <Button variant="ghost" small icon="close" onClick={() => onHostCommand("comu.mcp.forgetApprovals")}>
              Forget approvals
            </Button>
          </>
        ) : null}
        {onOpenFile ? (
          <Button variant="ghost" small icon="file" onClick={() => onOpenFile(scope)}>
            Edit in settings file
          </Button>
        ) : null}
      </div>
    </>
  );
}

export type { CategoryId };
