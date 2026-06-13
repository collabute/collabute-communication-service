import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

const TEAMS_APP_DIR = path.resolve(import.meta.dirname);
const OUTPUT_DIR = path.join(TEAMS_APP_DIR, 'dist');
const TEMPLATE_PATH = path.join(TEAMS_APP_DIR, 'manifest.template.json');
const ICON_FILES = ['color.png', 'outline.png'] as const;

interface TeamsPackageConfig {
  gatewayDomain: string;
  teamsAppId: string;
}

function loadEnvFile(): void {
  const explicit = process.env.ENV_FILE;
  if (explicit) {
    const envPath = path.isAbsolute(explicit) ? explicit : path.resolve(process.cwd(), explicit);
    if (!fs.existsSync(envPath)) {
      throw new Error(`ENV_FILE not found: ${envPath}`);
    }
    dotenv.config({ path: envPath });
    return;
  }

  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const candidates = [`.env.${nodeEnv}.local`, `.env.${nodeEnv}`, '.env.local', '.env'];

  for (const candidate of candidates) {
    const envPath = path.resolve(process.cwd(), candidate);
    if (!fs.existsSync(envPath)) continue;
    dotenv.config({ path: envPath });
    return;
  }

  throw new Error(
    'No env file found. Set ENV_FILE=.env.development (or .env.staging / .env.production).',
  );
}

function normalizeGatewayDomain(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error('Gateway domain is empty.');
  }

  if (trimmed.includes('://')) {
    return new URL(trimmed).hostname;
  }

  return trimmed.split('/')[0] ?? trimmed;
}

function resolveGatewayDomain(): string {
  const explicit = process.env.TEAMS_GATEWAY_DOMAIN;
  if (explicit) {
    return normalizeGatewayDomain(explicit);
  }

  const gatewayUrl = process.env.API_GATEWAY_URL;
  if (!gatewayUrl) {
    throw new Error('Set TEAMS_GATEWAY_DOMAIN or API_GATEWAY_URL in your env file.');
  }

  return normalizeGatewayDomain(gatewayUrl);
}

function resolveTeamsAppId(): string {
  const teamsAppId = process.env.TEAMS_APP_ID?.trim();
  if (!teamsAppId) {
    throw new Error('Set TEAMS_APP_ID in your env file.');
  }

  return teamsAppId;
}

function renderManifest(template: string, config: TeamsPackageConfig): string {
  return template
    .replaceAll('${TEAMS_APP_ID}', config.teamsAppId)
    .replaceAll('${GATEWAY_DOMAIN}', config.gatewayDomain);
}

function copyIcons(outputDir: string): void {
  for (const iconFile of ICON_FILES) {
    const sourcePath = path.join(TEAMS_APP_DIR, iconFile);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Missing icon: ${sourcePath}`);
    }

    fs.copyFileSync(sourcePath, path.join(outputDir, iconFile));
  }
}

function createZipArchive(outputDir: string): string {
  const zipPath = path.join(outputDir, 'collabute-teams.zip');
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }

  execSync('zip -j collabute-teams.zip manifest.json color.png outline.png', {
    cwd: outputDir,
    stdio: 'inherit',
  });

  return zipPath;
}

function main(): void {
  loadEnvFile();

  if (!fs.existsSync(TEMPLATE_PATH)) {
    throw new Error(`Missing template: ${TEMPLATE_PATH}`);
  }

  const config: TeamsPackageConfig = {
    gatewayDomain: resolveGatewayDomain(),
    teamsAppId: resolveTeamsAppId(),
  };

  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const manifest = renderManifest(template, config);

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, 'manifest.json'), manifest);
  copyIcons(OUTPUT_DIR);

  const zipPath = createZipArchive(OUTPUT_DIR);

  console.log('Teams app package built:');
  console.log(`  TEAMS_APP_ID=${config.teamsAppId}`);
  console.log(`  GATEWAY_DOMAIN=${config.gatewayDomain}`);
  console.log(`  ZIP=${zipPath}`);
}

main();
