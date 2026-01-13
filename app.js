import express from 'express';
import cron from 'node-cron';
import storage from 'node-persist';
import fetch from 'node-fetch';

const app = express();
const PORT = process.env.PORT || 3000;
const TIMEZONE = process.env.TZ || 'Asia/Shanghai';

// Init storage (replaces Cloudflare KV)
await storage.init({
    dir: './data/stats',
    stringify: JSON.stringify,
    parse: JSON.parse,
    encoding: 'utf8'
});

// Load accounts from ENV
// 1. Support simple pairs: NAME_1, URL_1, NAME_2, URL_2...
// 2. Support ACCOUNTS_JSON (fallback)
let ACCOUNTS = [];

// Try numbered variables (up to 10)
for (let i = 1; i <= 10; i++) {
    const name = process.env[`NAME_${i}`];
    const url = process.env[`URL_${i}`];
    if (name && url) {
        ACCOUNTS.push({ name, url });
    }
}

// Fallback to ACCOUNTS_JSON if no numbered variables found
if (ACCOUNTS.length === 0) {
    const rawAccounts = process.env.ACCOUNTS_JSON || '[]';
    try {
        ACCOUNTS = JSON.parse(rawAccounts);
    } catch (e) {
        const matches = [...rawAccounts.matchAll(/name\s*:\s*([^,}]+)\s*,\s*url\s*:\s*([^}]+)/g)];
        if (matches.length > 0) {
            ACCOUNTS = matches.map(m => ({
                name: m[1].trim().replace(/^["']|["']$/g, ''),
                url: m[2].trim().replace(/^["']|["']$/g, '')
            }));
        }
    }
}
console.log(`Loaded ${ACCOUNTS.length} accounts.`);

// Logic from worker.js adapted for Node.js
async function getResults() {
    return await Promise.all(ACCOUNTS.map(async (account) => {
        try {
            const response = await fetch(account.url);
            const data = await response.json();

            const usedBytes = data.bw_counter_b;
            const totalBytes = data.monthly_bw_limit_b;
            const serviceId = new URL(account.url).searchParams.get("service");

            // Use the specified timezone
            const todayLabel = new Intl.DateTimeFormat('zh-CN', {
                month: '2-digit', day: '2-digit', timeZone: TIMEZONE
            }).format(new Date()).replace('/', '-');

            // 1. Read history from local storage
            let history = await storage.getItem(`history_${serviceId}`) || [];

            // 2. Real-time today used calculation
            let todayUsed = 0;
            if (history.length > 0) {
                const lastRecord = history[history.length - 1];
                if (lastRecord.date !== todayLabel) {
                    todayUsed = usedBytes - lastRecord.used;
                } else {
                    const prevRecord = history[history.length - 2];
                    todayUsed = prevRecord ? (usedBytes - prevRecord.used) : 0;
                }
            }
            if (todayUsed < 0) todayUsed = 0;

            // 3. Merge today
            const existingIdx = history.findIndex(h => h.date === todayLabel);
            if (existingIdx !== -1) {
                history[existingIdx].used = usedBytes;
            } else {
                history.push({ date: todayLabel, used: usedBytes });
            }

            // 4. Calculate daily average remaining
            const resetDay = data.bw_reset_day_of_month;
            const now = new Date();
            // Get local time in the specified timezone
            const tzTimeStr = now.toLocaleString("en-US", { timeZone: TIMEZONE });
            const tzTime = new Date(tzTimeStr);

            let nextResetDate = new Date(tzTime.getFullYear(), tzTime.getMonth(), resetDay);
            if (tzTime.getDate() >= resetDay) {
                nextResetDate = new Date(tzTime.getFullYear(), tzTime.getMonth() + 1, resetDay);
            }

            const diffTime = nextResetDate - tzTime;
            const remainingDays = Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
            const remainingBytes = totalBytes - usedBytes;
            const dailyAvgRemainingGB = Math.max(0, (remainingBytes / remainingDays) / 1e9).toFixed(2);

            return {
                name: account.name,
                serviceId,
                used: usedBytes,
                total: totalBytes,
                percent: ((usedBytes / totalBytes) * 100).toFixed(2),
                todayUsed: (todayUsed / 1e9).toFixed(2),
                dailyAvgRemaining: dailyAvgRemainingGB,
                history: history.slice(-7),
                resetDay: data.bw_reset_day_of_month
            };
        } catch (err) {
            console.error(`Error fetching for ${account.name}:`, err.message);
            return { name: account.name, error: err.message };
        }
    }));
}

// HTML Generator logic (same as worker.js)
function generateHTML(results) {
    const validResults = results.filter(r => !r.error);
    const errorMessages = results.filter(r => r.error).map(r => `<p style="color:red">Error ${r.name}: ${r.error}</p>`).join('');

    const cards = validResults.map((item, index) => {
        const labels = item.history.map(h => h.date);
        const dataPoints = item.history.map((h, i, arr) => {
            if (i === 0) return 0;
            let diff = h.used - arr[i - 1].used;
            return Math.max(0, diff / 1e9).toFixed(2);
        });

        return `
      <div class="card">
        <h2>${item.name}</h2>
        <div class="highlight-container">
          <div class="highlight-item">今日已用: <span>${item.todayUsed} GB</span></div>
          <div class="highlight-item">剩余日均: <span class="avg-val">${item.dailyAvgRemaining} GB</span></div>
        </div>
        <div class="progress-container">
          <div class="progress-bar" style="width: ${item.percent}%; background: #4caf50"></div>
        </div>
        <div class="stat-grid">
          <div><div class="label">已用/总量</div><b>${(item.used / 1e9).toFixed(2)}G / ${(item.total / 1e9).toFixed(0)}G</b></div>
          <div><div class="label">使用占比</div><b>${item.percent}%</b></div>
          <div><div class="label">重置日期</div><b>每月${item.resetDay}号</b></div>
        </div>
        <canvas id="chart-${index}" height="180"></canvas>
      </div>
       <script>
        (function() {
            try {
                const ctx = document.getElementById('chart-${index}');
                new Chart(ctx, {
                  type: 'bar',
                  data: {
                    labels: ${JSON.stringify(labels)},
                    datasets: [
                        { 
                            label: '用量 (GB)', 
                            data: ${JSON.stringify(dataPoints)}, 
                            backgroundColor: '#3498db',
                            order: 2,
                            datalabels: {
                                display: true,
                                anchor: 'end',
                                align: 'top',
                                offset: -2,
                                color: '#3498db',
                                font: { weight: 'bold', size: 10 }
                            }
                        },
                        {
                            label: '剩余日均 (GB)',
                            data: new Array(${labels.length}).fill(${item.dailyAvgRemaining}),
                            type: 'line',
                            borderColor: '#95a5a6',
                            borderWidth: 1.5,
                            borderDash: [5, 5],
                            pointRadius: 0,
                            fill: false,
                            order: 1,
                            datalabels: { display: false }
                        }
                    ]
                  },
                  options: { 
                    plugins: { 
                        legend: { display: false },
                        tooltip: { enabled: true }
                    },
                    scales: {
                        y: { beginAtZero: true, grid: { color: '#eee' } },
                        x: { grid: { display: false } }
                    },
                    layout: { padding: { top: 25 } }
                  }
                });
            } catch (e) {
                console.error('Chart error:', e);
            }
        })();
      </script>`;
    }).join('');

    return `<!DOCTYPE html><html lang="zh-CN"><head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>流量监控</title>
    <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/chartjs-plugin-datalabels@2.2.0/dist/chartjs-plugin-datalabels.min.js"></script>
    <script>Chart.register(ChartDataLabels);</script>
    <style>
      body { font-family: -apple-system, sans-serif; background: #f0f2f5; padding: 15px; margin: 0; }
      .container { display: flex; flex-wrap: wrap; justify-content: center; gap: 15px; max-width: 1200px; margin: 0 auto; }
      .card { 
        background: white; 
        border-radius: 12px; 
        padding: 16px; 
        width: 100%; 
        max-width: 380px; 
        box-sizing: border-box;
        box-shadow: 0 4px 12px rgba(0,0,0,0.08); 
      }
      h2 { margin: 0 0 12px 0; font-size: 1.25rem; color: #1a1a1a; }
      .highlight-container { display: flex; justify-content: space-between; margin: 10px 0; border-bottom: 1px solid #f0f0f0; padding-bottom: 10px; }
      .highlight-item { font-size: 0.9rem; color: #666; }
      .highlight-item span { color: #e67e22; font-weight: bold; font-size: 1.05rem; display: block; margin-top: 4px; }
      .highlight-item .avg-val { color: #95a5a6; }
      .progress-container { background: #eee; height: 8px; border-radius: 4px; overflow: hidden; margin: 12px 0; }
      .progress-bar { height: 100%; transition: width 0.5s ease; }
      .stat-grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; font-size: 0.75rem; margin-bottom: 15px; }
      .label { color: #999; margin-bottom: 2px; }
      b { color: #333; font-size: 0.8rem; display: block; word-break: break-all; }
    </style></head><body><div class="container">${errorMessages}${cards}</div></body></html>`;
}

// Express route
app.get('/', async (req, res) => {
    const results = await getResults();
    res.send(generateHTML(results));
});

// Scheduled task: Midnight update (same logic as worker.js scheduled)
cron.schedule('0 0 * * *', async () => {
    console.log('Running scheduled daily update...');
    for (const account of ACCOUNTS) {
        try {
            const response = await fetch(account.url);
            const data = await response.json();
            const serviceId = new URL(account.url).searchParams.get("service");

            const dateLabel = new Intl.DateTimeFormat('zh-CN', {
                month: '2-digit', day: '2-digit', timeZone: TIMEZONE
            }).format(new Date()).replace('/', '-');

            const kvKey = `history_${serviceId}`;
            let history = await storage.getItem(kvKey) || [];

            const idx = history.findIndex(h => h.date === dateLabel);
            if (idx !== -1) history[idx].used = data.bw_counter_b;
            else history.push({ date: dateLabel, used: data.bw_counter_b });

            await storage.setItem(kvKey, history.slice(-31));
            console.log(`Updated history for ${account.name}`);
        } catch (err) {
            console.error(`Scheduled update failed for ${account.name}:`, err.message);
        }
    }
}, {
    timezone: TIMEZONE
});

app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
    console.log(`Timezone: ${TIMEZONE}`);
    console.log(`Accounts: ${ACCOUNTS.length} configured`);
});
