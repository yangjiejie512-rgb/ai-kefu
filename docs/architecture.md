# AI 客服工作台技术架构与项目流程图

适用版本 0.3.95。收发消息流程以已通过收发验证的微信小店为例。快麦库存查询需要该店已绑定有效的仓库授权。

## 技术架构

```mermaid
flowchart LR
    Buyer["买家"] --> Wechat["微信小店"]
    Staff["客服和店主"] --> UI["React 客服工作台"]
    UI <-->|"浏览器请求与响应"| App
    Wechat -->|"推送客服消息"| Gateway
    subgraph Server["客服服务器"]
        Gateway["独立微信回调服务<br/>验签和加密消息入队"] -->|"后台拉取待处理事件"| App["Node.js 客服后台<br/>店铺路由、权限和会话"]
        App <-->|"读取与保存"| DB[("SQLite<br/>店铺、消息、知识和任务状态")]
        App <-->|"生成和校验回复"| AI["AI 接待逻辑<br/>规则、知识和业务工具"]
        App -->|"读取凭据"| Secrets["受保护的凭据存储"]
    end
    AI <-->|"模型请求与结果"| Model["已配置的大模型服务"]
    App <-->|"发送消息、查商品订单和处理售后"| Wechat
    App -->|"按店铺与规格查库存"| ERP["快麦 ERP"]
```

| 要修改的功能 | 源码入口 |
| --- | --- |
| 聊天界面、转交、商品展示与售后 | `src/` |
| API 路由、鉴权与业务模块装配 | [`server/app.mjs`](../server/app.mjs) |
| 微信回调收发与店铺路由 | [`server/wechat/`](../server/wechat/) |
| AI 接待决策与工具调用 | [`server/reception-reasoning.mjs`](../server/reception-reasoning.mjs) |
| 退货地址、操作预览及提交复核 | [`server/aftersales-addresses.mjs`](../server/aftersales-addresses.mjs)、[`server/aftersales.mjs`](../server/aftersales.mjs) |
| 仓库查询、会话规则与测试 | [`server/erp/`](../server/erp/)、[`shared/`](../shared/)、[`tests/`](../tests/) |

## 客服业务流程

```mermaid
flowchart TD
    Start["买家发起微信小店咨询"] --> Receive["回调验签并入队"]
    Receive --> Store["后台解密并去重，按店铺归入买家会话"]
    Store --> Mode{"当前会话是否由人工接管"}
    Mode -->|"是"| Human["客服查看会话并处理"]
    Mode -->|"否"| Context["AI 读取适用知识和当前买家的会话"]
    Context --> Query["需要业务数据时，核对本店商品、订单、物流或仓库"]
    Query --> Decision{"根据核对结果决定处理方式"}
    Decision -->|"能答或可补问"| Reply["回复买家或请买家补充必要信息"]
    Decision -->|"需人工处理"| Human
    Human --> Case{"需要提交退款或换货"}
    Case -->|"否"| Reply
    Case -->|"是"| Prepare["核对订单、售后状态和可用选项"]
    Prepare --> Review["生成方案，由店主确认并重新校验"]
    Review --> Submit["向微信提交并记录处理结果"]
    Human -->|"交回 AI"| Next["下一条买家消息由 AI 接待"]
    Reply --> Delivery["消息入发送队列，经该店通道发送并记录结果"]
```

商品预售设置来自微信小店，库存读自已绑定的仓库。退款和换货从已人工接管的会话准备方案，提交时需要店主权限及明确确认。工作台的聊天搜索查询系统已有记录，接入前的旧会话可在原微信工作台查阅。

## 团队开发流程

从 `main` 建立分支 → 修改业务代码 → 运行 `npm test` 和 `npm run build` → 提交 Pull Request → 同事复核 → 合并。服务器更新在部署流程中执行。

