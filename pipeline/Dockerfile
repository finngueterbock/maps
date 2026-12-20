# The data pipeline in a box: docker build -t maps-pipeline -f pipeline/Dockerfile .
# then: docker run --rm -v "$PWD:/repo" -w /repo maps-pipeline python pipeline/build.py
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY pipeline/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt
