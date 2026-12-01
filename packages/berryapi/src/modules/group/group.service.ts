import { InstanceManager } from "../../managers/InstanceManager.js";
import { HttpError } from "../../utils/http-error.js";
import { toMediaPayload } from "../../utils/media-input.js";

type GroupRecord = {
  id?: string;
  subject?: string;
  participants?: unknown[];
  [key: string]: unknown;
};

const findGroup = async (manager: InstanceManager, instanceName: string, jid: string): Promise<GroupRecord | null> => {
  const groups = await manager.fetchGroups(instanceName) as GroupRecord[];
  return groups.find((group) => group.id === jid) ?? null;
};

export class GroupService {
  constructor(private readonly manager: InstanceManager) {}

  private async groups(instanceName: string) {
    return (await this.manager.getProvider(instanceName)).groups;
  }

  async create(instanceName: string, input: { subject: string; participants: string[] }) {
    return (await this.groups(instanceName)).create(input.subject, input.participants);
  }

  async updatePicture(instanceName: string, input: { jid: string; url?: string; path?: string; base64?: string }) {
    await (await this.groups(instanceName)).updatePicture(input.jid, await toMediaPayload(input));
    return { jid: input.jid, updated: true };
  }

  async updateSubject(instanceName: string, input: { jid: string; subject: string }) {
    await (await this.groups(instanceName)).updateSubject(input.jid, input.subject);
    return { jid: input.jid, subject: input.subject };
  }

  async updateDescription(instanceName: string, input: { jid: string; description?: string }) {
    await (await this.groups(instanceName)).updateDescription(input.jid, input.description);
    return { jid: input.jid, description: input.description ?? "" };
  }

  async inviteCode(instanceName: string, input: { jid: string }) {
    const inviteCode = await (await this.groups(instanceName)).inviteCode(input.jid);
    if (!inviteCode) {
      throw new HttpError(403, "Could not get the invite code. This session must be a group admin.");
    }
    return { jid: input.jid, inviteCode, inviteUrl: `https://chat.whatsapp.com/${inviteCode}` };
  }

  async revokeInviteCode(instanceName: string, input: { jid: string }) {
    const inviteCode = await (await this.groups(instanceName)).revokeInvite(input.jid);
    return {
      jid: input.jid,
      inviteCode,
      inviteUrl: inviteCode ? `https://chat.whatsapp.com/${inviteCode}` : undefined,
    };
  }

  async sendInvite(instanceName: string, input: { jid: string; numbers: string[]; caption?: string }) {
    return (await this.groups(instanceName)).sendInvite(input.jid, input.numbers, input.caption);
  }

  async findByInviteCode(instanceName: string, input: { inviteCode: string }) {
    return (await this.groups(instanceName)).inviteInfo(input.inviteCode);
  }

  async acceptInvite(instanceName: string, input: { inviteCode: string }) {
    const groupJid = await (await this.groups(instanceName)).join(input.inviteCode);
    return { groupJid };
  }

  async findByJid(instanceName: string, input: { jid: string }) {
    try {
      return await (await this.groups(instanceName)).metadata(input.jid);
    } catch {
      const group = await findGroup(this.manager, instanceName, input.jid);
      if (!group) {
        throw new HttpError(404, `Group ${input.jid} not found.`);
      }
      return group;
    }
  }

  async fetchAll(instanceName: string) {
    return this.manager.fetchGroups(instanceName);
  }

  async members(instanceName: string, input: { jid: string }) {
    const metadata = await (await this.groups(instanceName)).metadata(input.jid);
    return {
      jid: input.jid,
      participants: metadata.participants ?? [],
    };
  }

  async updateMembers(
    instanceName: string,
    input: { jid: string; participants: string[]; action: "add" | "remove" | "promote" | "demote" | "approve" | "reject" },
  ) {
    const groups = await this.groups(instanceName);
    const actions = {
      add: groups.addParticipants,
      remove: groups.removeParticipants,
      promote: groups.promoteParticipants,
      demote: groups.demoteParticipants,
      approve: groups.approveJoinRequests,
      reject: groups.rejectJoinRequests,
    } as const;

    const results = await actions[input.action](input.jid, input.participants);
    return { jid: input.jid, action: input.action, results };
  }

  async updateSetting(
    instanceName: string,
    input: { jid: string; setting: "announcement" | "not_announcement" | "locked" | "unlocked" },
  ) {
    await (await this.groups(instanceName)).updateSetting(input.jid, input.setting);
    return { jid: input.jid, setting: input.setting };
  }

  async toggleEphemeral(instanceName: string, input: { jid: string; expiration: number }) {
    await (await this.groups(instanceName)).setEphemeral(input.jid, input.expiration);
    return { jid: input.jid, expiration: input.expiration };
  }

  async leave(instanceName: string, input: { jid: string }) {
    await (await this.groups(instanceName)).leave(input.jid);
    return { jid: input.jid, left: true };
  }
}
