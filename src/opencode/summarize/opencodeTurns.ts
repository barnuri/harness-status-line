import { OpencodeToolCall } from './opencodeToolCall.ts';
import type { OpencodeSessionMessage, OpencodeTurn } from './types.ts';

interface TurnGroup {
  readonly starter: OpencodeSessionMessage | null;
  readonly replies: OpencodeSessionMessage[];
}

/**
 * Splits an opencode session's messages into turns: each user prompt plus the assistant messages after it.
 * A synthetic or compaction message also starts a turn, and assistant replies before any starter form a turn with an empty prompt,
 * because the loaded message window of a long autonomous run or a compacted session can hold no user message.
 */
export class OpencodeTurns {
  private static readonly USER = 'user';
  private static readonly TURN_STARTERS: ReadonlySet<string | undefined> = new Set([OpencodeTurns.USER, 'synthetic', 'compaction']);
  private static readonly ASSISTANT = 'assistant';
  private static readonly SKILL_TOOL = 'Skill';
  private static readonly ERROR_REASON = 'error';
  private static readonly DEFAULT_REASON = 'stop';

  static split(messages: ReadonlyArray<OpencodeSessionMessage>, isSessionRunning: boolean): OpencodeTurn[] {
    const groups: TurnGroup[] = [];
    for (const message of messages) {
      if (OpencodeTurns.TURN_STARTERS.has(message.type)) {
        groups.push({ starter: message, replies: [] });
        continue;
      }
      if (message.type !== OpencodeTurns.ASSISTANT) {
        continue;
      }
      const current = groups.at(-1);
      if (current) {
        current.replies.push(message);
        continue;
      }
      groups.push({ starter: null, replies: [message] });
    }
    return groups.map((group, index) => {
      const isLast = index === groups.length - 1;
      return OpencodeTurns.turn(group, !isLast || !isSessionRunning);
    });
  }

  private static turn({ starter, replies }: TurnGroup, isComplete: boolean): OpencodeTurn {
    const calls = replies.flatMap((reply) =>
      (reply.content ?? []).map((part) => OpencodeToolCall.from(part)).filter((call) => call !== null),
    );
    const head = starter ?? replies[0];
    const startedAt = head?.time?.created ?? 0;
    const last = replies.at(-1);
    const endedAt = last?.time?.completed ?? last?.time?.created ?? startedAt;
    const attachedSkills = (starter?.skills ?? []).map((skill) => skill.name).filter((name): name is string => !!name);
    const toolSkills = calls
      .filter((call) => call.tool === OpencodeTurns.SKILL_TOOL && typeof call.input['skill'] === 'string')
      .map((call) => String(call.input['skill']));
    return {
      turnId: head?.id ?? String(startedAt),
      prompt: starter?.type === OpencodeTurns.USER ? (starter.text ?? '') : '',
      startedAt,
      skills: [...new Set([...attachedSkills, ...toolSkills])],
      calls,
      answer: OpencodeTurns.answer(last),
      durationMs: Math.max(0, endedAt - startedAt),
      outputTokens: replies.reduce((sum, reply) => sum + (reply.tokens?.output ?? 0), 0),
      reason: last?.error ? OpencodeTurns.ERROR_REASON : (last?.finish ?? OpencodeTurns.DEFAULT_REASON),
      isComplete,
    };
  }

  private static answer(reply: OpencodeSessionMessage | undefined): string {
    return (reply?.content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n')
      .trim();
  }
}
