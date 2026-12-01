# 单商品测试 BLOCKED

原因：路线 A：Google Gemini 免费层（最快）
  1. 访问 https://aistudio.google.com/apikey 申请免费 API Key (1500 req/day)
  2. set GOOGLE_API_KEY=你的key
  3. (可选) set GOOGLE_MODEL=gemini-2.0-flash  # 默认就用这个

路线 B：本地 Ollama（完全零成本+离线）
  1. 下载 Ollama Desktop https://ollama.com/download
  2. 启动后 ollama pull llava:latest  （或 gemma3:4b）
  3. set OLLAMA_LOCAL=1

图片路径：D:\Desktop\课程\项目：ai拼车助手\vibecoding\pindao_collector\downloaded_images_v2\PHOTO_SET\01.jpg
模型：(未设置)

请先设置环境变量后重试：
```
set OLLAMA_API_KEY=sk-xxx
set OLLAMA_MODEL=<vision-model-name>
python run_single_test.py
```
