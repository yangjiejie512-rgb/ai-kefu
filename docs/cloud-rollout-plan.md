# AI客服上云与产品化实施计划

目标是把接收消息、AI处理、人工协作与数据存储放到长期在线的服务器。完成迁移与真实验收后，原电脑关机不影响服务器接待；只把网页或安装包发给同事，不能让当前电脑上的后台自动变成云服务。

当前阶段：已准备Linux云端部署模板、受保护的首次管理员初始化与跨平台凭据加密适配。尚未购买/部署服务器或域名，未更改DNS、微信回调、API接待方式或当前cpolar。不能宣布已经实现24小时云接待。

## 第一阶段采购参考

按6–15名同时在线客服、4–10家店起步，建议4vCPU、8GB内存、100GB以上SSD、固定公网IPv4、5–12Mbps公网带宽、Ubuntu24.04LTS x86_64、大陆地域。模型使用现有API，不必购买GPU。该规格是工程起点；实际买家消息速率、模型限流、附件数量和持续保存时间决定最终容量，需要上线前压测验证。

2026-11-26核对的官方参考（只读查询，未登录、下单或购买）：

| 选择 | 配置/参考 | 注意 |
|---|---|---|
| 腾讯云轻量首单活动，建议先选 | 4核8GB、120GB SSD、10Mbps、1500GB/月；1年活动报价630元 | 同实名主体的轻量产品首单资格、限购1次；大陆上海/广州/北京/成都/南京，以账户可售地域为准 |
| 腾讯云轻量企业首单，可满足资格时优先 | 4核8GB、180GB SSD、12Mbps、2000GB/月；1年活动报价690元 | 企业实名认证且符合轻量产品首单资格，限购1次 |
| 阿里云轻量/ECS | 按4vCPU/8GiB、100GB以上SSD及固定公网IPv4选配 | 官方公开页面未返回可确认的对应活动结算价，暂不引用社区优惠价 |

推荐先选腾讯云轻量首单4核8GB/120GB/10Mbps的一年套餐，符合企业资格则加60元选择690元的180GB/12Mbps套餐。活动入口为[腾讯云轻量官方活动页](https://cloud.tencent.com/act/pro/lhsale)，配置及价格由该页使用的腾讯官方只读接口核对，完整请求与归一化结果见本文末尾。报价不等于当前账号已经取得购买资格，最终仍须核对登录后的配置、库存、首单资格、总价及退款条件。

630元和690元均为本次核对的首购活动价，不能承诺以后续费同价。官方活动页仅说明境内实例续费折扣起点；[官方价格总览](https://cloud.tencent.com/document/product/1207/73452/)另列日常价格和时长折扣。应在付款前查看该账号/规格的续费结算，不以首年活动价估算永久成本。此前普通产品页2499元/年的方案只是标准价参考，并非本轮性价比推荐。

腾讯官方说明[重启实例不会改变公网IP](https://cloud.tencent.com/document/product/1207/44571)，[套餐带宽是公网方向的上限](https://cloud.tencent.com/document/product/1207/44755)，不能理解为任何网络条件下都有保证速率。后续若主动更换IP，须同步调整DNS和平台IP白名单。阿里备选入口为[轻量应用服务器](https://www.aliyun.com/product/swas)及[云资源优惠页](https://www.aliyun.com/benefit/select/cloud-discount)。域名、模型API、套餐外流量、备份存储及后续短信服务费用需另计。

大陆公网网站上线前，按所选服务商流程完成域名实名与ICP备案。[腾讯云资源条件](https://cloud.tencent.com/document/product/243/18908/)要求符合条件的大陆服务器/轻量服务器、包年包月购买3个月及以上，备案期间剩余至少1个月，并满足公网IP和带宽条件；[阿里云服务器备案资源说明](https://help.aliyun.com/zh/icp-filing/basic-icp-service/support/server-check-faq)也列出了包月期限、地域和公网资源要求。不要先买不符合备案要求的试用/短期资源，再假设可以直接备案；具体主体和用途按购买、备案页面核对。

购买前还需确认：选择腾讯或阿里、就近大陆地域、准备使用的域名/主体、年付或满足备案条件的包月预算。购买后只需提供服务商、系统、地域、公网IP、域名和受控远程管理方式；密码、私钥、AppSecret不要发在聊天里。

## 第二阶段：先迁自己的后台

部署说明与可审阅文件位于 [deploy/cloud/README.md](../deploy/cloud/README.md)。后台监听本机环回地址，由HTTPS nginx公开；数据库和主密钥持久化、限制读取权限；专用服务用户和进程重启保证程序不依赖桌面窗口。HTTPS存活检查、登录检查与真实店铺收发分开验收。

先新建云端空实例，初始化超级管理员，再填写AI凭据和一间微信店。Windows原DPAPI文件不能直接复制到Linux解密，应重新填写已保存凭据。完整历史数据迁移需要一致性备份、隔离演练、员工权限/登录状态/待发队列核对和专门切换；当前模板不包含自动迁移所有Windows数据的工具。现有电脑及cpolar在验收前保留。

微信官方[自研客服接入说明](https://developers.weixin.qq.com/doc/store/shop/guide/connect/kf.html)要求提前配置回调URL并先完成测试；切到API模式后，新增咨询走API路径，系统未完成时可能丢失咨询。[稳定访问令牌文档](https://developers.weixin.qq.com/doc/store/shop/API/apimgnt/common/api_getstableaccesstoken.html)说明40164为IP不在白名单，应添加实际出口IP。新服务器须实测凭据、出口IP、回调签名和真实买家回复后才能接替现有接收端。

第一家真实验收至少覆盖：普通问候、按连续消息结合上下文、商品有知识时回答/缺信息交人工、所有售后与发票及改地址/尺码/款式先提示等候再通知人工、人工认领与员工共享、买家图片/链接/附件、AI关闭后的纯人工接待。仅HTTP健康或“回调验证成功”不等于这些都已完成。

现有本机中继固定4318、回调路径固定 `/wechat/callback`，模板先提供单店接收器。4–10家是采购容量目标，多个微信AppID仍需逐店规划接收域名/网关路由并验证，不能直接改变端口后假设可用。其他平台依各自官方授权接入，未授权渠道不能通过打包网页登录直接完成接入。

## 第三阶段：员工共用与发布管理

自己的超级管理员创建/邀请员工，分配店铺；所有员工访问同一HTTPS后台，服务器提供会话、操作、头像昵称、权限和配置。更新后台后员工刷新页面即可同步；没有理由把AI和店铺密钥分发给员工电脑。程序更新使用版本目录、校验清单、升级前备份及可恢复的旧版本。

当前版本入口只记录发布信息，不执行自动下载/安装。原生桌面封装、签名升级通道、更新失败恢复、短信验证码登录及发行者管理台属于后续独立功能，不能把网页入口等同为已完成的软件安装包。

## 第四阶段：对外销售

推荐先采用“一位客户一套实例、数据库和主密钥”，在产品验证阶段控制客户之间的数据与权限边界。当前超级管理员管理自己的店铺，不等于已经实现你作为发行者统管多个客户的授权和版本。

多租户共享服务还需要租户隔离的权限与存储、发行者/客户管理员/员工三级体系、授权计费与到期、配额及审计、升级签名与回滚策略。完成这些之前，不承诺共享SaaS商业功能已经可售。Windows10/11和现代浏览器先验收；Windows7现代浏览器支持受限，需要专门验证，不能因为打成软件就承诺全兼容。

## 上线判定

拿到真实服务器与域名并完成准备 → 演练备份/恢复 → HTTPS及首次管理员初始化 → 保存凭据并验证接口 → 约定切换窗口并停止旧处理器 → 逐店验证真实收发与人工分流 → 邀请员工 → 最后验证原电脑关闭后仍接待。未通过最后一步前，保持原电脑服务及现有回退配置可用。

## 官方公开报价核对记录

核对日期：2026-11-26。来源入口：[腾讯云轻量专场](https://cloud.tencent.com/act/pro/lhsale)。从该官方页面的 `__NEXT_DATA__` 读取活动ID及商品ID，从官方公开脚本读取只读配置/价格查询格式。本次只调用以下查询端点，没有携带Cookie、登录身份或支付参数，没有调用创建订单、续费或购买接口。

商品配置查询为 `POST https://act-api.cloud.tencent.com/dianshi/query-template-page-goods`，JSON请求体：

```json
{"activity_id":157751163164147,"preview":0}
```

返回中，`1596301053538799` 对应新用户4核8G/120GB SSD/10M/1500G月流量，企业商品 `1596553469068239` 对应4核8G/180GB SSD/12M/2000GB月流量。新用户条件包含同实名主体轻量产品无付费订单记录及个人/企业实名认证；企业商品额外要求企业身份。当前匿名查询不代表某一账号已通过资格检查。

价格查询为 `POST https://act-api.cloud.tencent.com/dianshi/query-price`。请求头 `Content-Type: application/json`，公开来源为上述活动页；无Authorization、Cookie。核对用的完整非身份JSON请求体：

```json
{
  "activity_id":157751163164147,
  "preview":0,
  "goods":[
    {"act_id":1596301053538799,"type":"lighthouse_v5","page_from":"act_page","goods_param":{"BlueprintId":"LINUX_UNIX","area":1,"ddocUnionConnect":0,"goodsNum":1,"imageId":"lhbp-eqora508","scenario":"0","timeSpanUnit":"12m","zone":"","regionId":4,"type":"bundle_starter_mc_prom_lg8_01"}},
    {"act_id":1596553469068239,"type":"lighthouse_v5","page_from":"act_page","goods_param":{"BlueprintId":"LINUX_UNIX","area":1,"ddocUnionConnect":0,"goodsNum":1,"imageId":"lhbp-eqora508","scenario":"0","timeSpanUnit":"12m","zone":"","regionId":4,"type":"bundle_gen_mc_lg8_01"}}
  ]
}
```

实测批次还包含买赠与三年报价。HTTP200、`code:0`、`msg:"ok"`，归一化结果如下；金额原始单位为分，CNY金额除100为元，`act_id` 是公开商品ID，不是已创建订单或可锁价凭证；响应未提供订单/锁价quoteID。

```json
{
  "currency":"CNY",
  "quotes":[
    {"act_id":1596301053538799,"real_cost":63000,"total_cost":252000,"amount_unit":"pent","policy":25,"time_span":12,"time_unit":"m","yuan":630,"purpose":"first-purchase"},
    {"act_id":1596553469068239,"real_cost":69000,"total_cost":276000,"amount_unit":"pent","policy":25,"time_span":12,"time_unit":"m","yuan":690,"purpose":"enterprise-first-purchase"},
    {"act_id":2005436501398563,"real_cost":100800,"total_cost":252000,"amount_unit":"pent","policy":40,"time_span":12,"time_unit":"m","yuan":1008,"purpose":"buy-gift-section"},
    {"act_id":1596311981534352,"real_cost":226800,"total_cost":756000,"amount_unit":"pent","policy":30,"time_span":36,"time_unit":"m","yuan":2268,"purpose":"three-year-first-purchase"}
  ],
  "renewalSamePriceVerified":false,
  "accountEligibilityVerified":false,
  "orderCreated":false
}
```

续费证据仅限[官方活动页](https://cloud.tencent.com/act/pro/lhsale)公开的境内续费折扣说明与[官方价格总览](https://cloud.tencent.com/document/product/1207/73452/)的基础价格/时长规则。没有对应实际实例与登录账号时，不能从首购报价推定续费金额。上述请求是核对记录，不应作为自动购买脚本；商品、活动、系统镜像和接口格式均可能变化。
