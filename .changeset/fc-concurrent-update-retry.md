---
"alchemy-aliyun": patch
---

Retry transient Alibaba Cloud FC `409 ConcurrentUpdateError` responses with bounded backoff without retrying other `409` conflicts.
