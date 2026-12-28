'use strict';
/*
 * Regenerates profile.txt from live GitHub data so the CRT text stays
 * dynamic: name, role (bio), top languages, repo/star/follower counts,
 * joined year, and the current contribution streak. Static bits (OS,
 * stack extras, powered-by line) come from settings.json.
 *
 * Runs in GitHub Actions before build.cjs, and can also run locally:
 *   node crt/update-profile.cjs [--user USERNAME]
 * Set GH_TOKEN to avoid API rate limits. If the streak lookup fails,
 * the Streak line is omitted instead of showing a made-up number.
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const COLUMNS = 27; // right-panel width used by renderer.js

function topLanguages(repos, limit = 5) {
  const counts = new Map();
  for (const repo of repos) {
    if (repo.fork || !repo.language) continue;
    counts.set(repo.language, (counts.get(repo.language) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name]) => name);
}

function wrapStack(items) {
  const indent = '       '; // aligns under the first item, after "Stack: "
  const tokens = items.map((item, i) => item + (i < items.length - 1 ? ',' : ''));
  const lines = [];
  let line = 'Stack: ';
  for (const token of tokens) {
    const candidate = line.endsWith(' ') ? line + token : line + ' ' + token;
    if (candidate.length > COLUMNS && line.trim() !== 'Stack:') {
      lines.push(line);
      line = indent + token;
    } else {
      line = candidate;
    }
  }
  lines.push(line);
  return lines;
}

function computeStreak(days) {
  // days: [{date: 'YYYY-MM-DD', level: number}] sorted ascending.
  // A still-empty latest day does not break the streak yet.
  let i = days.length - 1;
  if (i >= 0 && days[i].level === 0) i -= 1;
  let streak = 0;
  while (i >= 0 && days[i].level > 0) {
    streak += 1;
    i -= 1;
  }
  return streak;
}

function pair(left, right) {
  return (left.length < 15 ? left.padEnd(15) : left + ' ') + right;
}

function formatProfile(data, settings) {
  const header = (settings.prompt || '{username}@nixos:~$')
    .replaceAll('{username}', data.username)
    .replace(/:~\$$/, '');
  const role = (data.bio || settings.roleFallback || 'Full-stack developer')
    .split('\n')[0].trim();
  const stack = [...data.languages];
  for (const extra of settings.stackExtras || []) {
    if (!stack.includes(extra)) stack.push(extra);
  }
  const lines = [
    header,
    '-'.repeat(COLUMNS),
    'Name: ' + data.name,
    'Role: ' + role,
    'OS: ' + (settings.os || 'NixOS'),
    ...wrapStack(stack),
    '',
    pair('Repos: ' + data.repos, 'Stars: ' + data.stars),
    pair('Followers: ' + data.followers, 'Joined: ' + data.joined),
  ];
  if (data.streak != null) lines.push('Streak: ' + data.streak + ' days');
  lines.push('', ...(settings.poweredBy || [
    'Powered by: Coffee &',
    '            curiosity',
  ]));
  return lines.join('\n') + '\n';
}

async function fetchJson(url, request) {
  const headers = {
    'User-Agent': 'crt-readme',
    'Accept': 'application/vnd.github+json',
  };
  if (process.env.GH_TOKEN) headers.Authorization = 'Bearer ' + process.env.GH_TOKEN;
  const res = await request(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw Error('GitHub API ' + res.status + ' untuk ' + url);
  return res.json();
}

function parseFollowers(html) {
  // The web profile counter can be higher than the API count: followers
  // whose accounts are suspended or flagged still count on the page but
  // are hidden from the API list and count.
  const m = html.match(/tab=followers"[\s\S]{0,3000}?<span[^>]*>([\d,]+)<\/span>\s*followers/);
  return m ? Number(m[1].replaceAll(',', '')) : null;
}

async function fetchFollowersWeb(user, request) {
  try {
    const res = await request('https://github.com/' + user, {
      headers: { 'User-Agent': 'crt-readme', 'Accept': 'text/html' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    return parseFollowers(await res.text());
  } catch {
    return null;
  }
}

async function fetchStreak(user, request) {
  try {
    const res = await request('https://github.com/users/' + user + '/contributions', {
      headers: { 'User-Agent': 'crt-readme' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const days = [...html.matchAll(/data-date="([\d-]+)"[^>]*data-level="(\d)"/g)]
      .map(m => ({ date: m[1], level: Number(m[2]) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    return days.length ? computeStreak(days) : null;
  } catch {
    return null;
  }
}

async function update(args, request = fetch) {
  const read = name => fs.readFile(path.join(__dirname, name), 'utf8');
  const settings = JSON.parse(await read('settings.json'));
  const i = args.indexOf('--user');
  const user = (i >= 0 && args[i + 1]) || settings.username ||
    process.env.GITHUB_REPOSITORY_OWNER || '';
  if (!/^[a-z\d-]{1,39}$/i.test(user)) {
    throw Error('Isi username di settings.json atau jalankan dari GitHub Actions.');
  }
  const profile = await fetchJson('https://api.github.com/users/' + user, request);
  const repos = [];
  for (let page = 1; ; page += 1) {
    const batch = await fetchJson(
      'https://api.github.com/users/' + user + '/repos?per_page=100&page=' + page,
      request);
    repos.push(...batch);
    if (batch.length < 100) break;
  }
  const data = {
    username: user,
    name: profile.name || user,
    bio: profile.bio || '',
    languages: topLanguages(repos),
    repos: profile.public_repos,
    stars: repos.filter(r => !r.fork)
      .reduce((sum, r) => sum + (r.stargazers_count || 0), 0),
    followers: (await fetchFollowersWeb(user, request)) ?? profile.followers,
    joined: String(profile.created_at).slice(0, 4),
    streak: await fetchStreak(user, request),
  };
  const text = formatProfile(data, settings);
  await fs.writeFile(path.join(__dirname, 'profile.txt'), text);
  console.log('profile.txt diperbarui dari data GitHub @' + user + ':');
  console.log(text);
  return data;
}

if (require.main === module) {
  update(process.argv.slice(2)).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
module.exports = { formatProfile, topLanguages, wrapStack, computeStreak, parseFollowers, update };
