FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-noto-cjk libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
    libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 \
    libasound2 libpango-1.0-0 libcairo2 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && playwright install chromium
COPY . .
ENV PINDAO_BIND_HOST=0.0.0.0 PINDAO_OUTPUT_ROOT=/data/output PINDAO_COLLECTION_HEADLESS=1
VOLUME ["/data/output"]
CMD ["sh", "-c", "python -m backend.migrate && python -m backend.supervisor & exec uvicorn backend.main:app --host 0.0.0.0 --port ${PINDAO_PORT:-8000}"]
