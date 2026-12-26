# The e2e jobs' image: Node with Debian's Chromium (and its matching driver) and Firefox ESR, so a
# job no longer installs them with apt on every run. Built by the ci-images job (docs/development/ci.md)
# into $CI_REGISTRY_IMAGE/ci/browsers; rebuilt weekly and whenever this file changes.
#
# Roboto is the browsers' system-ui and sans-serif font, as on an Android phone: the layout tests
# measure a phone's rows (calendarTitle.browser.test.tsx), and Debian's own default, DejaVu Sans, is
# wide enough to cut titles that fit on a phone.
FROM node:26-bookworm
RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends chromium chromium-driver firefox-esr \
       fonts-roboto-unhinted \
    && rm -rf /var/lib/apt/lists/* \
    && printf '%s\n' \
       '<?xml version="1.0"?>' \
       '<!DOCTYPE fontconfig SYSTEM "fonts.dtd">' \
       '<fontconfig>' \
       '  <alias><family>system-ui</family><prefer><family>Roboto</family></prefer></alias>' \
       '  <alias><family>sans-serif</family><prefer><family>Roboto</family></prefer></alias>' \
       '</fontconfig>' > /etc/fonts/local.conf \
    && fc-match system-ui | grep -q Roboto \
    && npm install -g corepack@0.37.0 && corepack enable
ENV CHROME_BIN=/usr/bin/chromium \
    CHROMEDRIVER_BIN=/usr/bin/chromedriver \
    FIREFOX_BIN=/usr/bin/firefox-esr
