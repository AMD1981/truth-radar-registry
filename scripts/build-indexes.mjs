#!/usr/bin/env node
/**
 * TruthRadar Public Registry 靜態索引自動建置器（零外部依賴）
 * 功能：
 * 1. 掃描 reports/<platform>/<videoId>.json 並自動計算多模型共識（consensus）
 * 2. 產出 channels/<platform>/<channelKey>.json（頻道歷史查核統計與影片清單）
 * 3. 產出 indexes/recent-high-risk.json 與 indexes/stats.json
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const REPORTS_DIR = path.join(ROOT_DIR, 'reports');
const CHANNELS_DIR = path.join(ROOT_DIR, 'channels');
const INDEXES_DIR = path.join(ROOT_DIR, 'indexes');

/**
 * 跨平台確定性頻道識別鍵（防頻道改名洗白）：
 * 1. 優先使用永久不變的 channelId（如 YouTube 的 UC... 24 碼）
 * 2. 若未提供 channelId，退回對頻道名稱取 SHA-256 前 16 碼
 */
export function computeChannelKey(channelName, channelId = '') {
  const cleanId = String(channelId || '').trim();
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(cleanId)) {
    return cleanId;
  }
  const normalized = String(channelName || '').trim().toLowerCase();
  if (!normalized) return '';
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function scoreToRiskLevel(score) {
  if (score >= 75) return 'critical';
  if (score >= 50) return 'high';
  if (score >= 25) return 'medium';
  return 'low';
}

function computeConsensus(entries) {
  const validScores = entries
    .map((e) => Number(e.overallScore))
    .filter((n) => Number.isFinite(n));
  const avg = validScores.length
    ? Math.round(validScores.reduce((a, b) => a + b, 0) / validScores.length)
    : 0;

  const uniqueModels = [...new Set(entries.map((e) => e.model).filter(Boolean))];
  const minScore = validScores.length ? Math.min(...validScores) : 0;
  const maxScore = validScores.length ? Math.max(...validScores) : 0;

  let status = 'single_entry';
  if (uniqueModels.length >= 2) {
    status = maxScore - minScore >= 40 ? 'disputed' : 'multi_model_consensus';
  }

  return {
    entryCount: entries.length,
    uniqueModels,
    averageScore: avg,
    riskLevel: validScores.length ? scoreToRiskLevel(avg) : 'insufficient',
    status,
    updatedAt: new Date().toISOString(),
  };
}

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

async function main() {
  const files = await collectReportFiles(REPORTS_DIR);
  const channelMap = new Map();
  const highRiskVideos = [];
  let totalEntries = 0;

  for (const file of files) {
    const raw = await fs.readFile(file, 'utf8');
    const data = JSON.parse(raw);

    const consensus = computeConsensus(data.entries || []);
    const channelName = data.videoMeta?.channelName || '';
    const channelId = data.videoMeta?.channelId || '';
    const channelKey = computeChannelKey(channelName, channelId);

    data.videoMeta = {
      ...data.videoMeta,
      channelId,
      channelKey,
    };
    data.consensus = consensus;
    totalEntries += consensus.entryCount;

    // 寫回更新後的 consensus 與標準化 channelKey
    await fs.writeFile(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');

    const latestAnalyzedAt = (data.entries || [])
      .map((e) => e.analyzedAt || '')
      .sort()
      .pop() || consensus.updatedAt;

    const summaryItem = {
      platform: data.platform,
      videoId: data.videoId,
      title: data.videoMeta.title,
      channelName,
      channelKey,
      url: data.videoMeta.url,
      averageScore: consensus.averageScore,
      riskLevel: consensus.riskLevel,
      status: consensus.status,
      entryCount: consensus.entryCount,
      uniqueModels: consensus.uniqueModels,
      latestAnalyzedAt,
    };

    if (consensus.averageScore >= 50) {
      highRiskVideos.push(summaryItem);
    }

    if (channelKey) {
      const mapId = `${data.platform}:${channelKey}`;
      if (!channelMap.has(mapId)) {
        channelMap.set(mapId, {
          schemaVersion: '1.0',
          platform: data.platform,
          channelKey,
          channelId,
          channelName,
          knownChannelNames: channelName ? [channelName] : [],
          totalVideos: 0,
          highRiskVideos: 0,
          mediumRiskVideos: 0,
          lowRiskVideos: 0,
          averageRiskScore: 0,
          updatedAt: new Date().toISOString(),
          videos: [],
        });
      }
      const ch = channelMap.get(mapId);
      if (channelName && !ch.knownChannelNames.includes(channelName)) {
        ch.knownChannelNames.push(channelName);
      }
      ch.videos.push(summaryItem);
    }
  }

  // 寫入各頻道歷史統計 JSON
  for (const ch of channelMap.values()) {
    ch.videos.sort((a, b) => (b.latestAnalyzedAt || '').localeCompare(a.latestAnalyzedAt || ''));
    ch.totalVideos = ch.videos.length;
    ch.highRiskVideos = ch.videos.filter((v) => v.averageScore >= 50).length;
    ch.mediumRiskVideos = ch.videos.filter((v) => v.averageScore >= 25 && v.averageScore < 50).length;
    ch.lowRiskVideos = ch.videos.filter((v) => v.averageScore < 25).length;
    ch.averageRiskScore = Math.round(
      ch.videos.reduce((acc, v) => acc + v.averageScore, 0) / ch.totalVideos
    );

    const outDir = path.join(CHANNELS_DIR, ch.platform);
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(
      path.join(outDir, `${ch.channelKey}.json`),
      `${JSON.stringify(ch, null, 2)}\n`,
      'utf8'
    );
  }

  // 寫入近期高風險索引與全庫統計
  highRiskVideos.sort((a, b) => (b.latestAnalyzedAt || '').localeCompare(a.latestAnalyzedAt || ''));
  await fs.mkdir(INDEXES_DIR, { recursive: true });

  await fs.writeFile(
    path.join(INDEXES_DIR, 'recent-high-risk.json'),
    `${JSON.stringify(
      {
        schemaVersion: '1.0',
        generatedAt: new Date().toISOString(),
        totalCount: highRiskVideos.length,
        items: highRiskVideos.slice(0, 50),
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  await fs.writeFile(
    path.join(INDEXES_DIR, 'stats.json'),
    `${JSON.stringify(
      {
        schemaVersion: '1.0',
        generatedAt: new Date().toISOString(),
        totalVideos: files.length,
        totalEntries,
        totalChannels: channelMap.size,
        highRiskVideoCount: highRiskVideos.length,
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  console.log(
    `✅ 靜態索引建置完成：${files.length} 支影片、${totalEntries} 筆模型報告、${channelMap.size} 個頻道歷史檔案。`
  );
}

main();
