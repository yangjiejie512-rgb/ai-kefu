# AI 客服工作台

多店铺客服工作台，包含买家会话、AI 接待和人工转交、商品知识、物流查询和售后处理。此源码快照基于 0.3.95。

[技术架构与项目流程图](docs/architecture.md)

## 本机开发

安装 Node.js 24。在包含 `package.json` 的目录，把 `.env.example` 复制为 `.env`，使用模板中的本地配置。第一次启动时，程序会建立独立的空数据库。

```text
npm ci
npm run build
npm start
```

打开 [本机工作台](http://127.0.0.1:4317/)，在「账号与版本」建立本地管理员账号。修改前端后运行 `npm run build`。`npm run dev` 会构建前端并监听服务端代码变化。运行 `npm test` 可执行自动化测试。

## 项目目录

| 目录 | 内容 |
| --- | --- |
| `src` | React 客服界面 |
| `server` | Node.js 服务、SQLite 数据逻辑和渠道接口 |
| `shared` | 前后端共用的规则和数据格式 |
| `tests` | 自动化测试 |
| `deploy` | 云端部署、中继及维护工具 |
| `scripts` | 源码打包和本机维护工具 |

## GitHub 团队协作

在公司 GitHub 组织下创建空白私有仓库，从解压后的项目目录提交源码。在仓库的 `Settings` 里进入 `Collaborators and teams`，给有权限的同事或团队添加访问权限。日常修改可在独立分支完成，再开 Pull Request 供同事审阅。

本地数据库、日志、备份和密钥文件已加入 `.gitignore`。真店铺和模型凭据由开发人员在各自的测试环境中配置。部署时参考 [云端部署说明](deploy/cloud/README.md)，并在构建前按实际站点填写公开变量 `VITE_ICP_REGISTRATION_NUMBER`。

微信表情资源的来源和权利说明见 [资源清单](src/assets/wechat-emoji/SOURCES.json)。

