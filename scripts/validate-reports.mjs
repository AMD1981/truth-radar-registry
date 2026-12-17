#!/usr/bin/env node
/**
 * TruthRadar Public Registry CI 驗證腳本（零外部依賴）
 * 檢查項目：
 * 1. JSON 語法、必填欄位、分數範圍與合法風險等級
 * 2. 檔案路徑與 platform / videoId 一致性（防路徑穿越）
 * 3. 反個資／反金鑰外洩掃描（阻擋 API Key、Email 等敏感資訊混入）
 * 4. 選配 --check-urls 驗證引用網址實際可達（阻擋 AI 幻覺假網址）
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const REPORTS_DIR = path.join(ROOT_DIR, 'reports');
const CHECK_URLS = process.argv.includes('--check-urls');

const VALID_PLATFORMS = new Set(['youtube', 'tiktok', 'instagram', 'facebook']);
const VALID_RISKS = new Set(['low', 'medium', 'high', 'critical', 'insufficient']);
const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

// 敏感資訊外洩偵測（API Key、電子郵件等）
const SENSITIVE_PATTERNS = [
  { name: 'Google API Key', regex: /AIzaSy[0-9A-Za-z_-]{20,}/ },
  { name: 'OpenAI / Anthropic Key', regex: /\bsk-(?:proj-|ant-)?[0-9A-Za-z_-]{20,}/ },
  { name: 'Email 地址', regex: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/ },
];

async function collectReportFiles(dir) {
  const results = [];
  let entries = [];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectReportFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      results.push(full);
    }
  }
  return results;
}

async function verifyUrlReachable(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'TruthRadar-Registry-Validator/1.0' },
    });
    if (res.ok || res.status === 405 || res.status === 403) {
      return true; // 部分新聞站阻擋 HEAD 但網站有效
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function validateFile(filePath) {
  const rel = path.relative(ROOT_DIR, filePath);
  const errors = [];

  const rawText = await fs.readFile(filePath, 'utf8');

  // 1. 敏感資訊與個資檢查
  for (const pattern of SENSITIVE_PATTERNS) {
    if (pattern.regex.test(rawText)) {
      errors.push(`偵測到疑似敏感資訊或個資（${pattern.name}），禁止寫入公開靜態庫。`);
    }
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch (err) {
    return [`${rel}: JSON 語法錯誤 - ${err.message}`];
  }

  // 2. 路徑與欄位一致性
  const parts = rel.split(path.sep); // reports/<platform>/<videoId>.json
  const dirPlatform = parts[1];
  const fileVideoId = path.basename(filePath, '.json');

  if (data.schemaVersion !== '1.0') {
    errors.push('schemaVersion 必須為 "1.0"');
  }
  if (!VALID_PLATFORMS.has(data.platform) || data.platform !== dirPlatform) {
    errors.push(`platform ("${data.platform}") 與資料夾名稱 ("${dirPlatform}") 不符或不支援`);
  }
  if (typeof data.videoId !== 'string' || !VIDEO_ID_REGEX.test(data.videoId) || data.videoId !== fileVideoId) {
    errors.push(`videoId ("${data.videoId}") 格式不合法或與檔名 ("${fileVideoId}") 不符`);
  }

  if (!data.videoMeta || typeof data.videoMeta.title !== 'string' || !data.videoMeta.title.trim()) {
    errors.push('缺少 videoMeta.title');
  }
  if (!data.videoMeta || typeof data.videoMeta.url !== 'string' || !data.videoMeta.url.startsWith('https://')) {
    errors.push('videoMeta.url 必須為 https:// 開頭');
  }

  if (!Array.isArray(data.entries) || data.entries.length === 0) {
    errors.push('entries 必須為至少包含 1 筆分析紀錄的陣列');
  } else {
    const seenIds = new Set();
    for (let i = 0; i < data.entries.length; i++) {
      const e = data.entries[i];
      const prefix = `entries[${i}]`;
      if (!e.entryId || typeof e.entryId !== 'string') {
        errors.push(`${prefix} 缺少 entryId`);
      } else if (seenIds.has(e.entryId)) {
        errors.push(`${prefix} 的 entryId ("${e.entryId}") 重複`);
      } else {
        seenIds.add(e.entryId);
      }

      if (!e.model || typeof e.model !== 'string') {
        errors.push(`${prefix} 缺少 model`);
      }
      if (!VALID_RISKS.has(e.overallRisk)) {
        errors.push(`${prefix} overallRisk ("${e.overallRisk}") 不合法`);
      }
      if (typeof e.overallScore !== 'number' || !Number.isInteger(e.overallScore) || e.overallScore < 0 || e.overallScore > 100) {
        errors.push(`${prefix} overallScore 必須為 0~100 整數`);
      }
      if (!e.verdictTitle || !e.summary) {
        errors.push(`${prefix} 缺少 verdictTitle 或 summary`);
      }

      if (Array.isArray(e.evidenceUrls)) {
        for (const u of e.evidenceUrls) {
          if (typeof u !== 'string' || !/^https?:\/\//.test(u)) {
            errors.push(`${prefix} 包含不合法的 evidenceUrl: ${u}`);
          } else if (CHECK_URLS) {
            const ok = await verifyUrlReachable(u);
            if (!ok) {
              errors.push(`${prefix} 引用網址無法連線或不存在（疑為幻覺網址）: ${u}`);
            }
          }
        }
      }
    }
  }

  return errors.map((msg) => `${rel}: ${msg}`);
}

async function main() {
  const files = await collectReportFiles(REPORTS_DIR);
  if (files.length === 0) {
    console.log('尚未發現任何報告檔案，跳過驗證。');
    return;
  }

  const allErrors = [];
  for (const file of files) {
    const errs = await validateFile(file);
    allErrors.push(...errs);
  }

  if (allErrors.length > 0) {
    console.error('❌ 公開靜態庫驗證失敗：');
    for (const err of allErrors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`✅ 公開靜態庫驗證通過：共檢查 ${files.length} 份影片報告（URL 連線檢查：${CHECK_URLS ? '開啟' : '關閉'}）。`);
}

main();
