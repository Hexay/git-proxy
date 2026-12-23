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

import fs from 'node:fs';
import path from 'node:path';
import { Request } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Action } from '../../src/proxy/actions';
import { exec } from '../../src/proxy/processors/push-action/scanCommits';
import { createPushFixture, PushFixture } from './pushFixture';

const BLOCKED = 'blocked.example.com';
const { block } = vi.hoisted(() => ({ block: { literals: [] as string[] } }));

vi.mock('../../src/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/config')>()),
  getCommitConfig: () => ({ diff: { block } }),
  getPrivateOrganizations: () => [],
}));

describe('scanCommits', () => {
  let fixture: PushFixture;

  const commitFile = (content: string, file = 'file.txt') => {
    fs.writeFileSync(path.join(fixture.client, file), content);
    fixture.git(fixture.client, 'add', '.');
    return fixture.commit(`change ${file}`);
  };

  const push = async (to = fixture.git(fixture.client, 'rev-parse', 'HEAD')) => {
    fixture.git(fixture.client, 'push', '-q', fixture.repo, 'HEAD:refs/heads/feature');
    const action = new Action('1', 'push', 'POST', 1, 'https://example.com/test/repo.git');
    action.proxyGitPath = fixture.proxyGitPath;
    action.repoName = fixture.repoName;
    action.commitTo = to;
    action.branch = 'refs/heads/feature';
    return exec({} as Request, action);
  };

  beforeEach(() => {
    block.literals = [BLOCKED];
    fixture = createPushFixture();
  });

  afterEach(() => fixture.cleanup());

  it('allows a push without blocked content', async () => {
    commitFile('one\n');
    commitFile('two\n');

    const { error, steps } = await push();

    expect(error).toBe(false);
    expect(steps[0].logs.join('\n')).toContain('Scanning 2 commit(s)');
  });

  it('blocks content that one commit adds and a later one removes', async () => {
    const clean = commitFile('clean\n');
    const bad = commitFile(`clean\n${BLOCKED}\n`);
    const removed = commitFile('clean\n');

    const { error, errorMessage } = await push();

    expect(error).toBe(true);
    expect(errorMessage).toContain(`Commit ${bad}`);
    expect(errorMessage).toContain('file.txt');
    expect(errorMessage).not.toContain(clean);
    expect(errorMessage).not.toContain(removed);
  });

  it('blocks content that only existed on a merged side branch', async () => {
    const { client, git } = fixture;
    git(client, 'checkout', '-q', '-b', 'side');
    const bad = commitFile(BLOCKED, 'side.txt');
    commitFile('clean', 'side.txt');
    git(client, 'checkout', '-q', 'main');
    git(client, 'merge', '-q', '--no-ff', '-m', 'merge', 'side');

    expect((await push()).errorMessage).toContain(`Commit ${bad}`);
  });

  it('is not misled by file content that looks like a commit line', async () => {
    const bad = commitFile(`commit ${'a'.repeat(40)}\n${BLOCKED}\n`);
    commitFile('clean\n');

    const { errorMessage } = await push();

    expect(errorMessage).toContain(`Commit ${bad}`);
    expect(errorMessage).not.toContain('a'.repeat(40));
  });

  it('ignores blocked content that is already on the remote', async () => {
    const { client, git, repo } = fixture;
    commitFile(`${BLOCKED}\n`);
    git(client, 'push', '-q', repo, 'HEAD:refs/remotes/origin/main');
    commitFile(`${BLOCKED}\nnew line\n`);

    expect((await push()).error).toBe(false);
  });

  it('blocks the push when the commits cannot be determined', async () => {
    commitFile('one\n');

    const { error, errorMessage } = await push('deadbeef'.repeat(5));

    expect(error).toBe(true);
    expect(errorMessage).toContain('Failed to scan the pushed commits');
  });

  it('does not run git when no rules are configured', async () => {
    block.literals = [];

    const { error, steps } = await push('deadbeef'.repeat(5));

    expect(error).toBe(false);
    expect(steps[0].logs.join('\n')).toContain('No block rules are configured');
  });
});
