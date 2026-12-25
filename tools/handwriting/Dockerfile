# Handwriting tool of Kraing. It runs behind the web app and asks the backend who is signed in.
#   docker build -t kraing-handwriting tools/handwriting
# Drafts are written by Claude Code, signed in with CLAUDE_CODE_OAUTH_TOKEN (.env). Without Claude Code, reviewing still
# works:  --build-arg WITH_CLAUDE=0  makes a smaller image.
FROM python:3.12-slim

ARG WITH_CLAUDE=1
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    KRAING_ENV=/work/settings.env

RUN if [ "$WITH_CLAUDE" = "1" ]; then \
      apt-get update && apt-get install -y --no-install-recommends nodejs npm ca-certificates \
      && npm install -g @anthropic-ai/claude-code && npm cache clean --force \
      && rm -rf /var/lib/apt/lists/*; \
    fi

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY hw_annotator ./hw_annotator

RUN useradd --create-home kraing && mkdir -p /images /work && chown kraing /images /work
USER kraing
VOLUME ["/images", "/work"]
EXPOSE 5200
CMD ["python", "-m", "hw_annotator", "serve", "--platform", "http://backend:5100", "--host", "0.0.0.0", "--port", "5200", "--images", "/images", "--work", "/work"]
