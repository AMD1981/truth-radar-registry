# TruthRadar Public Registry（公開靜態查核庫）

本儲存庫為 **TruthRadar** 的開放原始碼公開靜態查核資料庫，永久遵守「**100% 公開透明、Git 歷史全程可稽核、多模型並陳不單一覆蓋、對事不對人、零個人資料**」原則。

任何組織或社群皆可自由 Fork 本儲存庫，建立屬於自己信任社群的公開靜態庫，並在 TruthRadar 擴充功能設定頁填入自訂的 Registry Base URL。

---

## 目錄結構

```text
truth-radar-registry/
├── schema/video-report.schema.json     # 單一影片多模型報告 JSON Schema
├── reports/<platform>/<videoId>.json   # 原始公開報告（唯一真相來源，經 PR 審查寫入）
├── channels/<platform>/<channel>.json  # 由 CI 自動生成的頻道歷史統計檔
├── indexes/recent-high-risk.json       # 由 CI 自動生成的近期高風險影片索引
├── scripts/
│   ├── validate-reports.mjs            # PR 格式、反個資與來源連結驗證腳本
│   └── build-indexes.mjs               # 自動計算多模型共識、頻道歷史與近期索引
└── .github/workflows/
    ├── validate-pr.yml                 # PR 自動檢查工作流
    └── build-and-deploy.yml            # 合併 main 後自動重建索引並部署 GitHub Pages
```

---

## 如何發布與連接至擴充功能

1. 將本資料夾推送至您的 GitHub Organization（例如 `https://github.com/<your-org>/truth-radar-registry`）。
2. 至儲存庫 **Settings → Pages**，將 Source 設為 **GitHub Actions**。
3. 推送後，`build-and-deploy.yml` 會自動產出頻道歷史與索引並發布至：
   - GitHub Pages：`https://<your-org>.github.io/truth-radar-registry`
   - 或透過 jsDelivr CDN：`https://cdn.jsdelivr.net/gh/<your-org>/truth-radar-registry@main`
4. 在 TruthRadar 擴充功能側邊欄 → **設定** → 開啟「公開靜態查核庫」並填入上述網址即可！

---

## 本地驗證與建置索引指令

```bash
# 驗證所有報告格式與規則（加 --check-urls 可同時檢查引用網址是否可達）
node scripts/validate-reports.mjs

# 依 reports/ 重新計算多模型共識、頻道歷史檔與近期高風險索引
node scripts/build-indexes.mjs
```
