export function labelFor(path) {
  if (path === 'summary') return 'Summary';
  if (path === 'headline') return 'Headline';
  if (path === 'skills') return 'Skills order';
  const match = /^(experience|projects|activities)\.(\d+)\.description$/.exec(path || '');
  if (!match) return 'CV field';
  const section = { experience: 'Experience', projects: 'Project', activities: 'Activity' }[match[1]];
  return `${section} ${Number(match[2]) + 1}: description`;
}

function currentFor(data, path) {
  if (path === 'summary' || path === 'headline') return data[path === 'headline' ? 'title' : 'summary'];
  if (path === 'skills') return data.skills;
  const match = /^(experience|projects|activities)\.(\d+)\.description$/.exec(path || '');
  if (!match) return undefined;
  const section = { experience: 'exp', projects: 'proj', activities: 'act' }[match[1]];
  return data[section]?.[Number(match[2])]?.desc;
}

function writeValue(next, path, value) {
  if (path === 'summary' || path === 'headline') {
    next[path === 'headline' ? 'title' : 'summary'] = value;
    return true;
  }
  if (path === 'skills') {
    next.skills = [...value];
    return true;
  }
  const match = /^(experience|projects|activities)\.(\d+)\.description$/.exec(path || '');
  if (!match) return false;
  const section = { experience: 'exp', projects: 'proj', activities: 'act' }[match[1]];
  const index = Number(match[2]);
  if (!Array.isArray(next[section]) || !next[section][index]) return false;
  next[section] = [...next[section]];
  next[section][index] = { ...next[section][index], desc: value };
  return true;
}

function equalValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function applySuggestions(data, accepted) {
  const next = { ...data };
  let applied = 0;
  let stale = 0;
  for (const suggestion of accepted || []) {
    if (!suggestion || typeof suggestion.path !== 'string') continue;
    const current = currentFor(data, suggestion.path);
    if (current === undefined) continue;
    if (!equalValue(current, suggestion.before)) {
      stale += 1;
      continue;
    }
    if (!writeValue(next, suggestion.path, suggestion.after)) continue;
    applied += 1;
  }
  return { next, applied, stale };
}
