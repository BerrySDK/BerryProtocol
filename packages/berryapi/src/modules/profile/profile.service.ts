import { InstanceManager } from "../../managers/InstanceManager.js";
import { toMediaPayload } from "../../utils/media-input.js";

export class ProfileService {
  constructor(private readonly manager: InstanceManager) {}

  private async profile(instanceName: string) {
    return (await this.manager.getProvider(instanceName)).profile;
  }

  async fetchBusinessProfile(instanceName: string, input: { jid?: string }) {
    const state = await this.manager.getConnectionState(instanceName);
    return {
      instanceName,
      jid: input.jid,
      provider: "berryprotocol",
      state,
      note: "Business profile details are not exposed by BerryProtocol yet.",
    };
  }

  async fetchProfile(instanceName: string, input: { jid?: string }) {
    const provider = await this.manager.getProvider(instanceName);
    const state = await this.manager.getConnectionState(instanceName);
    const instance = await this.manager.getInstance(instanceName);
    const jid = input.jid ?? provider.profile.jid();
    const profilePictureUrl = jid
      ? await provider.chats.profilePictureUrl(jid).catch(() => undefined)
      : undefined;

    return {
      instanceName,
      jid,
      phoneNumber: instance.phoneNumber,
      profilePictureUrl: profilePictureUrl ?? null,
      connectionState: state,
    };
  }

  async updateName(instanceName: string, input: { name: string }) {
    await (await this.profile(instanceName)).updateName(input.name);
    return { name: input.name };
  }

  async updateStatus(instanceName: string, input: { status: string }) {
    await (await this.profile(instanceName)).updateStatus(input.status);
    return { status: input.status };
  }

  async updatePicture(instanceName: string, input: { url?: string; path?: string; base64?: string }) {
    await (await this.profile(instanceName)).updatePicture(await toMediaPayload(input));
    return { updated: true };
  }

  async removePicture(instanceName: string) {
    await (await this.profile(instanceName)).removePicture();
    return { removed: true };
  }

  async privacySettings(instanceName: string) {
    const settings = await this.manager.getSettings(instanceName);
    return settings.privacy ?? {};
  }

  async updatePrivacySettings(instanceName: string, input: Record<string, unknown>) {
    const instance = await this.manager.setSettings(instanceName, {
      privacy: input,
    });
    return instance.settings.privacy ?? {};
  }
}
