# 使用官方 Node.js 镜像作为基础镜像
FROM node:20-alpine

# 设置工作目录
WORKDIR /app

# 复制 package.json 和 package-lock.json
COPY package*.json ./

# 安装依赖
RUN npm install

# 复制应用代码
COPY . .

# 创建数据存储目录并设置权限（如果需要）
RUN mkdir -p data/stats

# 默认环境变量
ENV PORT=3000
ENV TZ=Asia/Shanghai
# ACCOUNTS_JSON 示例: '[{"name":"Label","url":"https://api..."}]'
ENV ACCOUNTS_JSON='[]'

# 暴露端口
EXPOSE 3000

# 运行应用
CMD ["npm", "start"]
