import type { GeminiProxySettings, GeminiProxyStatus } from "@openbot/contracts/ipc";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { GeminiProxyPanel, type GeminiProxyPort } from "../src/features/settings/GeminiProxyPanel";

function storyPort(initial: GeminiProxyStatus): GeminiProxyPort {
  let status = initial;
  return {
    getGeminiProxyStatus: async () => status,
    setGeminiProxySettings: async (settings: GeminiProxySettings) => {
      status = { ...status, settings };
      return status;
    },
    startGeminiProxy: async () => {
      status = { ...status, state: "running", startedByOpenBot: true };
      return status;
    },
    stopGeminiProxy: async () => {
      status = { ...status, state: "stopped", startedByOpenBot: false };
      return status;
    },
    setGeminiProxyAdminKey: async ({ adminKey }) => {
      status = { ...status, hasAdminKey: adminKey !== null };
      return status;
    },
    applyGeminiProxyCookies: async () => ({ status, cookieCount: 1, sessionCookie: true, error: null }),
  };
}

const settings: GeminiProxySettings = {
  folder: "C:\\proxy\\gemini-web-to-openai-proxy",
  command: "python -m app",
  url: "http://127.0.0.1:8000",
  startWithApp: true,
};

function PanelStory(props: { status: GeminiProxyStatus }) {
  return (
    <div class="settings-provider-section">
      <GeminiProxyPanel port={storyPort(props.status)} />
    </div>
  );
}

const meta = {
  title: "Settings/Gemini Web proxy",
  component: PanelStory,
  parameters: { layout: "padded" },
} satisfies Meta<typeof PanelStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Running: Story = {
  args: {
    status: {
      settings,
      bundled: false,
      state: "running",
      startedByOpenBot: true,
      hasAdminKey: true,
      account: { authenticated: true, mode: "authenticated", tier: "PRO" },
    },
  },
};
export const Stopped: Story = {
  args: {
    status: { settings, bundled: false, state: "failed", startedByOpenBot: false, hasAdminKey: true, account: null },
  },
};
export const SignedOut: Story = {
  args: {
    status: {
      settings,
      bundled: false,
      state: "running",
      startedByOpenBot: true,
      hasAdminKey: true,
      account: { authenticated: false, mode: "anonymous", tier: null },
    },
  },
};
export const NotSetUp: Story = {
  args: {
    status: {
      settings: { ...settings, folder: "" },
      bundled: false,
      state: "off",
      startedByOpenBot: false,
      hasAdminKey: false,
      account: null,
    },
  },
};
export const BuiltIn: Story = {
  args: {
    status: {
      settings: { ...settings, folder: "" },
      bundled: true,
      state: "stopped",
      startedByOpenBot: false,
      hasAdminKey: false,
      account: null,
    },
  },
};
