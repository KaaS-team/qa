# syntax=docker/dockerfile:1
# Optional Android emulator image for Maestro and mobile-mcp runs. Needs KVM on the host:
#   docker run --device /dev/kvm kaas-qa-emulator
# It builds on the runner image, so every tool there is present too.
ARG RUNNER_IMAGE=kaas-qa-runner
FROM ${RUNNER_IMAGE}

ARG ANDROID_API=34
ARG CMDLINE_TOOLS_VERSION=11076708
ENV ANDROID_SDK_ROOT=/opt/android-sdk \
    PATH=/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:/opt/android-sdk/emulator:$PATH

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends qemu-kvm libpulse0 libgl1 libnss3 \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /opt/android-sdk/cmdline-tools \
    && curl -fsSL -o /tmp/cmdline.zip "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_VERSION}_latest.zip" \
    && unzip -q /tmp/cmdline.zip -d /opt/android-sdk/cmdline-tools && rm /tmp/cmdline.zip \
    && mv /opt/android-sdk/cmdline-tools/cmdline-tools /opt/android-sdk/cmdline-tools/latest \
    && yes | sdkmanager --licenses >/dev/null \
    && sdkmanager "platform-tools" "emulator" "platforms;android-${ANDROID_API}" "system-images;android-${ANDROID_API};google_apis;x86_64" \
    && echo no | avdmanager create avd -n kaas -k "system-images;android-${ANDROID_API};google_apis;x86_64" \
    && chown -R node:node /opt/android-sdk
COPY deploy/images/emulator-start.sh /usr/local/bin/emulator-start
RUN chmod +x /usr/local/bin/emulator-start
USER node
ENTRYPOINT ["emulator-start"]
