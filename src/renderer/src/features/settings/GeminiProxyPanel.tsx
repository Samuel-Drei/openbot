import type {
  GeminiProxyCookieError,
  GeminiProxySettings,
  GeminiProxyState,
  GeminiProxyStatus,
  OpenBotDesktopApi,
} from "@openbot/contracts/ipc";
import { Badge, Button, Field, Input, SettingsSection, SwitchField, Textarea, toast } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createSignal, onSettled, Show } from "solid-js";

const STATUS_REFRESH_MS = 10_000;

export type GeminiProxyPort = Pick<
  OpenBotDesktopApi,
  | "getGeminiProxyStatus"
  | "setGeminiProxySettings"
  | "startGeminiProxy"
  | "stopGeminiProxy"
  | "setGeminiProxyAdminKey"
  | "applyGeminiProxyCookies"
>;

function geminiProxyPort(): GeminiProxyPort {
  return window.openbot;
}

const STATE_TEXT = {
  off: "customProvider.geminiProxy.state.off",
  stopped: "customProvider.geminiProxy.state.stopped",
  starting: "customProvider.geminiProxy.state.starting",
  running: "customProvider.geminiProxy.state.running",
  failed: "customProvider.geminiProxy.state.failed",
} as const satisfies Record<GeminiProxyState, string>;

const COOKIE_ERROR_TEXT = {
  noAdminKey: "customProvider.geminiProxy.error.noAdminKey",
  adminKeyRejected: "customProvider.geminiProxy.error.adminKeyRejected",
  unreachable: "customProvider.geminiProxy.error.unreachable",
  invalidCookies: "customProvider.geminiProxy.error.invalidCookies",
  reconnectFailed: "customProvider.geminiProxy.error.reconnectFailed",
} as const satisfies Record<GeminiProxyCookieError, string>;

const STATE_BADGE = {
  off: "outline",
  stopped: "warning-light",
  starting: "info-light",
  running: "success-light",
  failed: "destructive-light",
} as const satisfies Record<GeminiProxyState, string>;

export function GeminiProxyPanel(props: { port?: GeminiProxyPort | undefined }) {
  const { t } = useText();
  const port = () => props.port ?? geminiProxyPort();
  const [status, setStatus] = createSignal<GeminiProxyStatus | null>(null);
  const [draft, setDraft] = createSignal<GeminiProxySettings | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [adminKey, setAdminKey] = createSignal("");
  const [cookies, setCookies] = createSignal("");

  const showStatus = (next: GeminiProxyStatus) => {
    setStatus(next);
    if (draft() === null) setDraft({ ...next.settings });
  };
  const refresh = () => {
    void port()
      .getGeminiProxyStatus()
      .then(showStatus)
      .catch(() => undefined);
  };

  onSettled(() => {
    refresh();
    const timer = window.setInterval(refresh, STATUS_REFRESH_MS);
    return () => window.clearInterval(timer);
  });

  const change = (patch: Partial<GeminiProxySettings>) => {
    const current = draft();
    if (current) setDraft({ ...current, ...patch });
  };
  const run = async (action: () => Promise<GeminiProxyStatus>, failure: string) => {
    setBusy(true);
    try {
      showStatus(await action());
    } catch (error) {
      toast.error(failure, { error });
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const settings = draft();
    if (!settings) return;
    void run(async () => {
      const saved = await port().setGeminiProxySettings(settings);
      setDraft({ ...saved.settings });
      return saved;
    }, t("customProvider.geminiProxy.saveFailed"));
  };
  const saveAdminKey = (value: string | null) =>
    void run(async () => {
      const saved = await port().setGeminiProxyAdminKey({ adminKey: value });
      setAdminKey("");
      return saved;
    }, t("customProvider.geminiProxy.saveFailed"));
  const reconnect = async () => {
    const text = cookies();
    if (!text.trim()) return;
    setBusy(true);
    try {
      const result = await port().applyGeminiProxyCookies({ cookies: text });
      showStatus(result.status);
      if (result.error) {
        toast.error(t(COOKIE_ERROR_TEXT[result.error]));
        return;
      }
      setCookies("");
      if (result.sessionCookie) toast.success(t("customProvider.geminiProxy.reconnected"));
      else toast.warning(t("customProvider.geminiProxy.noSessionCookie"));
    } catch (error) {
      toast.error(t("customProvider.geminiProxy.actionFailed"), { error });
    } finally {
      setBusy(false);
    }
  };
  const start = () => void run(() => port().startGeminiProxy(), t("customProvider.geminiProxy.actionFailed"));
  const stop = () => void run(() => port().stopGeminiProxy(), t("customProvider.geminiProxy.actionFailed"));

  const state = (): GeminiProxyState => status()?.state ?? "off";
  const bundled = () => status()?.bundled === true;
  const configured = () => bundled() || Boolean(status()?.settings.folder);
  const running = () => state() === "running" || state() === "starting";
  const startLabel = () =>
    running() ? t("customProvider.geminiProxy.restart") : t("customProvider.geminiProxy.start");
  const runsOutside = () => state() === "running" && status()?.startedByOpenBot === false;
  const hasAdminKey = () => status()?.hasAdminKey === true;
  const account = () => status()?.account ?? null;
  const accountText = () => {
    const current = account();
    if (!current) return null;
    const text = current.authenticated
      ? t("customProvider.geminiProxy.account.authenticated")
      : t("customProvider.geminiProxy.account.anonymous");
    return current.tier ? `${text} · ${current.tier}` : text;
  };
  const accountVariant = () => (account()?.authenticated ? "success-light" : "warning-light");

  return (
    <SettingsSection
      title={t("customProvider.geminiProxy.title")}
      description={t("customProvider.geminiProxy.description")}
      actions={<Badge variant={STATE_BADGE[state()]}>{t(STATE_TEXT[state()])}</Badge>}
    >
      <Show when={draft()}>
        {(settings) => (
          <>
            <Field
              label={t("customProvider.geminiProxy.folder")}
              description={t("customProvider.geminiProxy.folderHint")}
            >
              <Input
                type="text"
                size="sm"
                value={settings().folder}
                disabled={busy()}
                onValueChange={(folder) => change({ folder })}
              />
            </Field>
            <Show when={!bundled()}>
              <Field label={t("customProvider.geminiProxy.command")}>
                <Input
                  type="text"
                  size="sm"
                  value={settings().command}
                  disabled={busy()}
                  onValueChange={(command) => change({ command })}
                />
              </Field>
            </Show>
            <Field label={t("customProvider.geminiProxy.url")}>
              <Input
                type="text"
                size="sm"
                value={settings().url}
                disabled={busy()}
                onValueChange={(url) => change({ url })}
              />
            </Field>
            <SwitchField
              checked={settings().startWithApp}
              disabled={busy()}
              onChange={(startWithApp) => change({ startWithApp })}
              label={t("customProvider.geminiProxy.startWithApp")}
            />
            <Show when={runsOutside()}>
              <Badge variant="outline">{t("customProvider.geminiProxy.runsOutside")}</Badge>
            </Show>
            <div class="settings-gemini-proxy-actions">
              <Button size="sm" variant="outline" disabled={busy()} onClick={save}>
                {t("customProvider.geminiProxy.save")}
              </Button>
              <Button size="sm" disabled={busy() || !configured() || runsOutside()} onClick={start}>
                {startLabel()}
              </Button>
              <Show when={status()?.startedByOpenBot}>
                <Button size="sm" variant="ghost" disabled={busy()} onClick={stop}>
                  {t("customProvider.geminiProxy.stop")}
                </Button>
              </Show>
            </div>
            <Show when={!bundled()}>
              <Field
                label={t("customProvider.geminiProxy.adminKey")}
                description={
                  hasAdminKey()
                    ? t("customProvider.geminiProxy.adminKeySaved")
                    : t("customProvider.geminiProxy.adminKeyHint")
                }
              >
                <Input
                  type="password"
                  size="sm"
                  autocomplete="off"
                  value={adminKey()}
                  disabled={busy()}
                  onValueChange={setAdminKey}
                />
              </Field>
              <div class="settings-gemini-proxy-actions">
                <Show when={hasAdminKey()}>
                  <Button size="sm" variant="ghost" disabled={busy()} onClick={() => saveAdminKey(null)}>
                    {t("customProvider.geminiProxy.removeAdminKey")}
                  </Button>
                </Show>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy() || !adminKey().trim()}
                  onClick={() => saveAdminKey(adminKey())}
                >
                  {t("customProvider.geminiProxy.saveAdminKey")}
                </Button>
              </div>
            </Show>
            <Show when={accountText()}>{(text) => <Badge variant={accountVariant()}>{text()}</Badge>}</Show>
            <Field
              label={t("customProvider.geminiProxy.cookies")}
              description={t("customProvider.geminiProxy.cookiesHint")}
            >
              <Textarea
                rows={4}
                spellcheck={false}
                autocomplete="off"
                value={cookies()}
                disabled={busy()}
                onValueChange={setCookies}
              />
            </Field>
            <div class="settings-gemini-proxy-actions">
              <Button
                size="sm"
                disabled={busy() || !cookies().trim() || !hasAdminKey() || state() !== "running"}
                onClick={() => void reconnect()}
              >
                {t("customProvider.geminiProxy.reconnect")}
              </Button>
            </div>
          </>
        )}
      </Show>
    </SettingsSection>
  );
}
