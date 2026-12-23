/**
 * Copyright 2026 GitProxy Contributors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Request } from 'express';
import parseDiff from 'parse-diff';

import { Action, Step } from '../../actions';
import { handleErrorAndLogInStep } from '../../../utils/errors';
import { checkGitVersion, gitLines, pushedCommitsLogOptions } from './git-operations';
import { collectMatches, combineMatches, formatMatches } from './scanDiff';

// Can't be faked by a pushed file: git starts every line of file content with ' ', '+' or '-'
const COMMIT_LINE = /^commit ([0-9a-f]{40,64})$/;

const getCommitDiffs = async (action: Action): Promise<Map<string, string[]>> => {
  const lines = await gitLines(`${action.proxyGitPath}/${action.repoName}`, [
    'log',
    '--patch',
    '--format=commit %H',
    ...pushedCommitsLogOptions(action),
  ]);

  const diffs = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of lines) {
    const sha = COMMIT_LINE.exec(line)?.[1];
    if (sha) {
      current = [];
      diffs.set(sha, current);
    } else {
      current.push(line);
    }
  }
  return diffs;
};

/** Applies the scanDiff rules to each pushed commit, as scanDiff only sees the end result. */
const exec = async (_req: Request, action: Action): Promise<Action> => {
  const step = new Step('scanCommits');

  try {
    const rules = combineMatches(action.project);
    if (rules.length === 0) {
      step.log('No block rules are configured, skipping.');
    } else {
      await checkGitVersion('Scanning each commit');
      const diffs = await getCommitDiffs(action);
      step.log(`Scanning ${diffs.size} commit(s)`);

      const findings = [...diffs].flatMap(([sha, lines]) => {
        const matches = collectMatches(parseDiff(lines.join('\n')), rules);
        return matches.length ? [`Commit ${sha}:\n\n${formatMatches(matches).join('\n\n')}`] : [];
      });

      if (findings.length > 0) {
        step.setError(
          '\n\nYour push has been blocked.\n\n' +
            'These commits add content that is not allowed. Removing it in a later commit is not enough, ' +
            'because it stays in the history. Please rewrite the commits and push again.\n\n' +
            `${findings.join('\n\n')}\n`,
        );
      }
    }
  } catch (error: unknown) {
    handleErrorAndLogInStep(step, error, 'Failed to scan the pushed commits');
  }

  action.addStep(step);
  return action;
};

exec.displayName = 'scanCommits.exec';
exec.isCollectible = true;

export { exec };
