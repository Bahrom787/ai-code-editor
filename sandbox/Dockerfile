# Runner service: receives commands from the backend and executes each one
# in a fresh, locked-down container built from ./image (ace-sandbox:latest).
FROM python:3.12-alpine

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY runner.py .

EXPOSE 8100
CMD ["uvicorn", "runner:app", "--host", "0.0.0.0", "--port", "8100"]
