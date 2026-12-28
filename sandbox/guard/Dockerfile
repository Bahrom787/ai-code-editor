# sandbox-guard: the only container with the Docker socket. Standard library only.
FROM python:3.12-alpine

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY guard.py .

EXPOSE 2375
CMD ["python", "guard.py"]
