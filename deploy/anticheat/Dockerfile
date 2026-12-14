# The anti-cheat service (the private awaychess-anticheat repo) with Maia-2, as a container.
# push.sh copies the service's source into ./source first: that repo is private, so nothing is cloned here.
FROM node:24-trixie-slim AS node

FROM python:3.12-slim-trixie
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 && rm -rf /var/lib/apt/lists/*

# The versions the service was calibrated with. CPU-only torch: the default build carries gigabytes of GPU code.
RUN pip install --no-cache-dir torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir maia2==0.11.0 chess==1.11.2

# Put the model in the image, so a restart never depends on a download.
RUN python -c "from maia2 import model; model.from_pretrained('blitz', device='cpu', save_root='/app/calibration/maia/models')"

WORKDIR /app
COPY source/ ./
COPY start.cjs ./
RUN useradd --system --uid 10001 anticheat && mkdir /data && chown anticheat /data
USER anticheat
ENV MAIA_PYTHON=/usr/local/bin/python DATA_DIR=/data
CMD ["node", "start.cjs"]
