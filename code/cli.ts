import path from 'node:path';
import { runFullBatch } from './server/batchRunner.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let outputPath: string | undefined;
  const outIdx = args.indexOf('--output');
  if (outIdx !== -1 && args[outIdx + 1]) {
    outputPath = path.resolve(args[outIdx + 1]);
  }

  const result = await runFullBatch({
    writeFiles: true,
    outputPath,
    inspectMediaIfAvailable: !args.includes('--no-media'),
  });

  console.log(`Generated ${result.plans.length} plans -> ${result.outputCsvPath}`);
  console.log(`Evaluation Report -> ${result.evaluationMdPath}`);
  console.log(`Usage Report -> ${result.usageReportPath}`);
  console.log(`Agent Traces -> ${result.tracesPath}`);
  console.log(
    `Independent Evaluator: ${result.passCount} PASS, ${result.warnCount} WARN, ${result.failCount} FAIL`
  );
  console.log(
    `CSV Validation: ${result.validation.valid ? 'VALID' : 'INVALID'} (${result.validation.uniqueCaseCount} unique cases)`
  );

  if (!result.validation.valid) {
    console.error('CSV validation errors:', result.validation.errors.slice(0, 10));
    process.exit(1);
  }
  if (result.failCount > 0) {
    console.error(`Independent evaluator reported ${result.failCount} FAIL verdict(s).`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Batch execution failed:', err);
  process.exit(1);
});
