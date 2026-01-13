const ACCOUNTS = [
    {
        name: "1111量",
        url: "https://justmysocks6.net/xxxxxxxxxxxxxxxxxxxxxxxxx"
    },

    {
        name: "222222",
        url: "https://justmysocks6.net/xxxxxxxxxxx"
    },
];

export default {
    async fetch(request, env, ctx) {
        try {
            const results = await Promise.all(ACCOUNTS.map(async (account) => {
                const response = await fetch(account.url);
                const data = await response.json();

                const usedBytes = data.bw_counter_b;
                const totalBytes = data.monthly_bw_limit_b;
                const serviceId = new URL(account.url).searchParams.get("service");

                // 获取北京时间日期标签 (MM-DD)
                const todayLabel = new Intl.DateTimeFormat('zh-CN', {
                    month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai'
                }).format(new Date()).replace('/', '-');

                // 1. 读取 KV 历史数据
                let history = JSON.parse((await env.JMS_STATS.get(`history_${serviceId}`)) || "[]");

                // 2. 实时计算今日已用
                // 逻辑：如果历史记录最后一条不是今天，那么 今日已用 = 当前总量 - 最后一条记录的用量
                let todayUsed = 0;
                if (history.length > 0) {
                    const lastRecord = history[history.length - 1];
                    if (lastRecord.date !== todayLabel) {
                        // 还没到零点存入时间，计算增量
                        todayUsed = usedBytes - lastRecord.used;
                    } else {
                        // 如果已经过了零点（KV已有今日记录），计算倒数第二条到现在的增量
                        const prevRecord = history[history.length - 2];
                        todayUsed = prevRecord ? (usedBytes - prevRecord.used) : 0;
                    }
                }
                if (todayUsed < 0) todayUsed = 0; // 处理重置月的情况

                // 3. 动态合并：确保图表显示今天
                const existingIdx = history.findIndex(h => h.date === todayLabel);
                if (existingIdx !== -1) {
                    history[existingIdx].used = usedBytes;
                } else {
                    history.push({ date: todayLabel, used: usedBytes });
                }

                // 4. 计算剩余日均 (Add daily average calculation)
                const resetDay = data.bw_reset_day_of_month;
                const now = new Date();
                const shTime = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Shanghai" })); // Get Shanghai time object

                let nextResetDate = new Date(shTime.getFullYear(), shTime.getMonth(), resetDay);
                // If today is past the reset day, the next reset is next month
                if (shTime.getDate() >= resetDay) {
                    nextResetDate = new Date(shTime.getFullYear(), shTime.getMonth() + 1, resetDay);
                }

                const diffTime = nextResetDate - shTime;
                const remainingDays = Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
                const remainingBytes = totalBytes - usedBytes;
                const dailyAvgRemainingGB = Math.max(0, (remainingBytes / remainingDays) / 1e9).toFixed(2);

                return {
                    name: account.name,
                    serviceId,
                    used: usedBytes,
                    total: totalBytes,
                    percent: ((usedBytes / totalBytes) * 100).toFixed(2),
                    todayUsed: (todayUsed / 1e9).toFixed(2), // 转换为 GB
                    dailyAvgRemaining: dailyAvgRemainingGB, // Add this field
                    history: history.slice(-7), // 仅显示最近7天
                    resetDay: data.bw_reset_day_of_month
                };
            }));

            return new Response(generateHTML(results), { headers: { 'content-type': 'text/html;charset=UTF-8' } });
        } catch (e) {
            return new Response(e.message, { status: 500 });
        }
    },

    async scheduled(event, env, ctx) {
        // 北京时间 0 点运行，存入截止到昨晚 24 点的最终数据
        for (const account of ACCOUNTS) {
            const response = await fetch(account.url);
            const data = await response.json();
            const serviceId = new URL(account.url).searchParams.get("service");

            const dateLabel = new Intl.DateTimeFormat('zh-CN', {
                month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai'
            }).format(new Date()).replace('/', '-');

            const kvKey = `history_${serviceId}`;
            let history = JSON.parse((await env.JMS_STATS.get(kvKey)) || "[]");

            const idx = history.findIndex(h => h.date === dateLabel);
            if (idx !== -1) history[idx].used = data.bw_counter_b;
            else history.push({ date: dateLabel, used: data.bw_counter_b });

            await env.JMS_STATS.put(kvKey, JSON.stringify(history.slice(-31)));
        }
    }
};

function generateHTML(results) {
    const cards = results.map((item, index) => {
        // 计算柱状图各点间的差值（每日用量）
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
    </style></head><body><div class="container">${cards}</div></body></html>`;
}