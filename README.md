# JMS Traffic Monitor Docker

JMS流量监控

## 环境变量说明

为了方便在 CasaOS、Portainer 等 Docker 图形界面中使用，提供了两种配置方式：

### 方式一：简单键值对（推荐）
直接添加 `NAME_x` 和 `URL_x` 配合使用即可（支持 1-10 组）：

| 变量名 | 示例值 | 说明 |
| :--- | :--- | :--- |
| `NAME_1` | 账号一 | 对应第一个账号显示的名称 |
| `URL_1` | https://... | 对应第一个账号的任务查询 URL |
| `NAME_2` | 账号二 | 对应第二个账号显示的名称 |
| `URL_2` | https://... | 对应第二个账号的任务查询 URL |
| `TZ` | Asia/Shanghai | 时区设置 |

### 方式二：JSON 数组（高级）
如果你习惯使用一个环境变量配置所有内容，可以使用 `ACCOUNTS_JSON`：

| 变量名 | 说明 |
| :--- | :--- |
| `ACCOUNTS_JSON` | `[{"name":"名称","url":"https://..."}]` |

## 功能特点
- **多账号支持**：支持配置多个 JMS API 链接进行监控。
- **每日用量图表**：展示最近 7 天的流量使用趋势柱状图。
- **本月热力图**：新增 GitHub 风格的月度流量热力图，直观查看每日用量强度。
- **永久历史记录**：自动记录并永久保存每日流量数据，不再仅限于 30 天。
- **智能计算**：自动处理重置日逻辑，计算剩余日均可用流量。

## 如何部署

### 1. 使用 Docker Run
```bash
docker run -d \
  --name jms-monitor \
  -p 3000:3000 \
  -e NAME_1="账号一" \
  -e URL_1="你的API链接" \
  -e TZ="Asia/Shanghai" \
  -v ./data:/app/data \
  --restart always \
  bbblq/jms-traffic-monitor:latest
```

### 2. 使用 Docker Compose
```yaml
services:
  traffic-monitor:
    image: bbblq/jms-traffic-monitor:latest
    container_name: traffic-monitor
    ports:
      - "3000:3000"
    environment:
      - TZ=Asia/Shanghai
      - NAME_1=查流量
      - URL_1=https://justmysocks6.net/members/getbwcounter.php?service=...
    volumes:
      - ./data:/app/data
    restart: always
```

## 数据持久化
历史流量数据会存储在容器内的 `/app/data` 目录。建议挂载本地目录以防容器更新时数据丢失。
