拼到啦官方商品采集器 V2（未在目标网站实测）

修复：
1. 英文商店链接按商品 ID 转到 m.smtownandstore.com 再抓取，必要时回退原链接。
2. 候选图片须为较大的纵向图片，排除小图、Logo、图标。
3. 跨不同商品复用的完全相同图片按 SHA256 过滤，排除公共店铺说明、公共公告等。
4. 单独输出 downloaded_images_v2 和 collection_result_v2.csv，不覆盖原采集结果。

Windows PowerShell 在本目录执行：
python -m pip install playwright pillow
python collect.py

最终状态 downloaded_unverified 表示已生成候选详情图片，仍需人工目视核对。
若缺失，查看 CSV 中 missing_detail_images，可能涉及动态加载、页面结构变化或访问限制。
注意：脚本尚未在你的本地商店网络环境运行验证，不保证全部28种一次通过。
