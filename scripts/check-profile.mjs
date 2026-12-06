// Validates profile.config.json. The build calls the same check first, so a
// broken config fails before anything is fetched or drawn.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MOTIFS = ['scan', 'graph', 'arena', 'heatmap', 'stream', 'venn'];

export function validateConfig(config) {
  const errors = [];
  const isText = value => typeof value === 'string' && value.trim() !== '';
  const text = (value, path) => {
    if (!isText(value)) errors.push(`${path} must be a non-empty string`);
  };
  const optionalText = (value, path) => {
    if (value !== undefined && !isText(value)) errors.push(`${path} must be a non-empty string when given`);
  };
  const url = (value, path) => {
    if (typeof value !== 'string' || !value.startsWith('https://')) errors.push(`${path} must be an https URL`);
  };
  const list = (value, path, min, max) => {
    if (!Array.isArray(value) || value.length < min || value.length > max) {
      errors.push(`${path} must have ${min === max ? min : `${min} to ${max}`} entries`);
      return [];
    }
    return value;
  };

  text(config.username, 'username');
  const profile = config.profile ?? {};
  text(profile.name, 'profile.name');
  text(profile.intro, 'profile.intro');
  list(profile.facts, 'profile.facts', 1, 5).forEach((fact, i) => {
    if (!Array.isArray(fact) || fact.length !== 2 || !fact.every(isText)) {
      errors.push(`profile.facts[${i}] must be a [label, value] pair of strings`);
    }
  });

  const featured = list(config.featured, 'featured', 2, 8);
  if (featured.length % 2 !== 0) errors.push('featured must have an even number of entries (two cards per row)');
  featured.forEach((project, i) => {
    const at = `featured[${i}]`;
    for (const key of ['name', 'event', 'date', 'description', 'stack', 'figure']) text(project?.[key], `${at}.${key}`);
    optionalText(project?.result, `${at}.result`);
    // url is optional: leave it out for a private repo, and the card isn't a link.
    if (project?.url !== undefined) url(project.url, `${at}.url`);
    if (!MOTIFS.includes(project?.motif)) errors.push(`${at}.motif must be one of ${MOTIFS.join(', ')}`);
  });

  list(config.more, 'more', 1, 8).forEach((project, i) => {
    for (const key of ['name', 'description', 'tag']) text(project?.[key], `more[${i}].${key}`);
    url(project?.url, `more[${i}].url`);
  });

  list(config.stack, 'stack', 1, 8).forEach((row, i) => {
    text(row?.label, `stack[${i}].label`);
    list(row?.items, `stack[${i}].items`, 1, 10).forEach((item, j) => text(item, `stack[${i}].items[${j}]`));
  });

  const log = config.log ?? {};
  list(log.experience, 'log.experience', 1, 6).forEach((entry, i) => {
    for (const key of ['when', 'title', 'detail']) text(entry?.[key], `log.experience[${i}].${key}`);
  });
  list(log.awards, 'log.awards', 1, 12).forEach((entry, i) => {
    for (const key of ['when', 'title']) text(entry?.[key], `log.awards[${i}].${key}`);
  });

  list(config.links, 'links', 1, 4).forEach((link, i) => {
    text(link?.label, `links[${i}].label`);
    url(link?.url, `links[${i}].url`);
  });
  return errors;
}

export function readConfig(path) {
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const errors = validateConfig(config);
  if (errors.length > 0) throw new Error(`Invalid ${path}:\n- ${errors.join('\n- ')}`);
  return config;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  readConfig('profile.config.json');
  console.log('profile.config.json is valid');
}
