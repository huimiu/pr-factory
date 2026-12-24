import fs from 'node:fs';
import path from 'node:path';

export function createFakeCopilotAgent() {
  return {
    kind: 'fake',

    async judgeComment({ comment }) {
      const body = String(comment.body || '').toLowerCase();
      if (body.includes('out of scope') || body.includes('out-of-scope')) {
        return {
          inScope: false,
          reasonable: true,
          ambiguous: false,
          reason: 'The comment asks for work outside this pull request.',
        };
      }
      if (body.includes('ambiguous') || body.includes('not sure') || body.includes('maybe')) {
        return {
          inScope: false,
          reasonable: true,
          ambiguous: true,
          reason: 'The comment is ambiguous and needs a person to decide.',
        };
      }
      if (body.includes('unreasonable') || body.includes('ignore this nonsense')) {
        return {
          inScope: false,
          reasonable: false,
          ambiguous: false,
          reason: 'The comment is not a reasonable review request.',
        };
      }
      return {
        inScope: true,
        reasonable: true,
        ambiguous: false,
        reason: 'The comment is a concrete request that belongs in this pull request.',
      };
    },

    async implementComment({ workDir, comment }) {
      const filePath = path.join(workDir, 'FACTORY_COMMENT_FIX.md');
      const previous = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '# Comment fixes\n';
      fs.writeFileSync(
        filePath,
        `${previous}\n- Addressed comment ${comment.id}: ${comment.body}\n`,
      );
      return {
        summary: `Wrote a local fake fix for comment ${comment.id}.`,
        filesChanged: ['FACTORY_COMMENT_FIX.md'],
      };
    },
  };
}
