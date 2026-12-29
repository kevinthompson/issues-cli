// Publishes the issue the panel shows, one publish at a time, so a slow one never overwrites a newer one.
const keyOf = (openIssue) => JSON.stringify(openIssue);

export function createPublisher({ publish, onError }) {
  let wanted = null;
  let publishedKey;
  let isPublishing = false;
  let latestRun = Promise.resolve();

  async function publishUntilCurrent() {
    isPublishing = true;
    while (publishedKey !== keyOf(wanted)) {
      publishedKey = keyOf(wanted);
      await publish(wanted).catch(onError);
    }
    isPublishing = false;
  }

  function catchUp() {
    if (!isPublishing) latestRun = publishUntilCurrent();
  }

  return {
    show(openIssue) {
      wanted = openIssue;
      catchUp();
    },
    republish(openIssue) {
      wanted = openIssue;
      publishedKey = undefined;
      catchUp();
    },
    settled: () => latestRun,
  };
}
