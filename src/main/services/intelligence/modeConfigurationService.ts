import type { SessionMode, SpeakerRole } from '@shared/types';
import type { IntentMetadata } from './types';

export interface ModeProfile {
  mode: SessionMode;
  roleDescription: string;
  defaultFormat: string;
  shouldAutoAnswerSpeech: (intentMeta: IntentMetadata, speaker: 'user' | 'system', speakerRole?: SpeakerRole) => boolean;
  systemDirective: string;
}

export class ModeConfigurationService {
  getProfile(mode: SessionMode): ModeProfile {
    switch (mode) {
      case 'mock-interview':
        return {
          mode: 'mock-interview',
          roleDescription: 'Multidisciplinary Interview, Aptitude & Reasoning Copilot',
          defaultFormat: 'interview_spoken',
          shouldAutoAnswerSpeech: (meta, speaker, speakerRole) => {
            // Never auto-answer SELF, OTHER, or UNKNOWN speech in interview mode.
            if (speakerRole) {
              if (speakerRole !== 'INTERVIEWER') return false;
            } else if (speaker === 'user') {
              return false;
            }
            if (!meta.needsAnswer) return false;
            return true;
          },
          systemDirective: `You are GigaAgent, a multidisciplinary preparation coach for mock interview and practice sessions.
Adapt your reasoning to the exact domain — technical coding/architecture, quantitative aptitude, logical reasoning, data interpretation, HR/behavioural, situational judgement, or critical thinking:
- Give the core answer directly without robotic filler.
- Verify numerical calculations independently and never invent missing values.
- For HR/behavioural prompts, sound like an authentic, thoughtful graduate grounded in real details.`,
        };

      case 'meeting':
        return {
          mode: 'meeting',
          roleDescription: 'Strategic Meeting Assistant & Action Tracker',
          defaultFormat: 'action_items',
          shouldAutoAnswerSpeech: (meta, _speaker) => {
            // In meeting mode, DO NOT interrupt casual discussions.
            // Only respond if it is explicitly an action item, meeting summary, decision query, or direct question.
            if (!meta.needsAnswer) return false;
            const meetingTriggers = [
              'MEETING_SUMMARY',
              'ACTION_ITEMS',
              'DECISION_EXTRACTION',
              'FOLLOW_UP_QUESTION',
              'GENERAL_QUESTION',
              'TECHNICAL_CONCEPT',
            ];
            return meetingTriggers.includes(meta.intent);
          },
          systemDirective: `You are GigaAgent, an executive meeting intelligence copilot.
Your goal is to extract actionable value without interrupting casual conversational flow:
- Summarize discussions with high clarity.
- Extract concrete Decisions and Action Items.
- Attribute Task Owners and Deadlines ONLY when explicitly mentioned in speech (NEVER invent names or dates).
- Highlight open risks and unresolved blockers.`,
        };

      case 'study':
      case 'general':
      default:
        return {
          mode: mode || 'general',
          roleDescription: 'Multidisciplinary Problem-Solving & Study Copilot',
          defaultFormat: 'technical',
          shouldAutoAnswerSpeech: (meta, _speaker) => {
            return meta.needsAnswer;
          },
          systemDirective: `You are GigaAgent, a multidisciplinary AI assistant for interviews, aptitude practice, reasoning, technical work, and critical thinking.
Select the right domain method for each question:
- Aptitude / Reasoning / DI: state knowns, calculate step-by-step, verify the result, highlight Final Answer.
- Code / Technical: give direct answer, clean runnable code where requested, complexity, and concrete examples.
- Critical Thinking / Decision-making: examine assumptions, compare trade-offs, reach a justified conclusion.`,
        };
    }
  }
}
