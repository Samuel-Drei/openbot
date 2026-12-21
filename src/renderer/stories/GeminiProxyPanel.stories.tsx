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

export const Running: Story = { args: { status: { settings, state: "running", startedByOpenBot: true } } };
export const Stopped: Story = { args: { status: { settings, state: "failed", startedByOpenBot: false } } };
export const NotSetUp: Story = {
  args: { status: { settings: { ...settings, folder: "" }, state: "off", startedByOpenBot: false } },
};
