/**
 * Four general routing fixes (2026-12-09), tested without a model and with wording other than the
 * independent set's: long-form "organize my downloads", a named destination folder, a described
 * website, and which project a follow-up change applies to.
 */
import { expect, test } from 'vitest';
import { Grammar } from '../src/planner/grammar';
import { createCoreGrammar } from '../src/planner/core-grammar';
import { createExtraGrammar } from '../src/planner/extra-grammar';
import { namedDestinations } from '../src/planner/named-destinations';
import { describesSite } from '../src/planner/app-grammar';
import { WorkingMemory } from '../src/working-memory';

const g = new Grammar();
g.addMany(createCoreGrammar(new WorkingMemory()));
g.addMany(createExtraGrammar());
const first = (text: string) => g.parse(text)?.steps[0];

test('the long way of saying "organize my downloads"', () => {
  expect(first('go through my downloads and sort everything into folders')).toMatchObject({ skill: 'files.organize', args: { path: 'downloads' } });
  expect(first('Could you go through the documents folder and tidy it all by type? Do not delete anything.')?.skill).toBe('files.organize');
  expect(first('In the folder "C:\\Box", please organise the downloads folder')).toMatchObject({ skill: 'files.organize', args: { path: 'C:\\Box\\Downloads' } });
  expect(first('go through the pictures folder in D:\\Stuff and organize them into separate folders such as photos and videos')).toMatchObject({
    skill: 'files.organize',
    args: { path: 'D:\\Stuff\\Pictures' },
  });
});

test('a request that says something else about it is left to the planner', () => {
  expect(first('go through my downloads and find the biggest file')?.skill).not.toBe('files.organize');
  expect(first('go through my downloads and organize everything by the project it belongs to')?.skill).not.toBe('files.organize');
});

test('a folder named as the destination is picked out', () => {
  expect(namedDestinations('zip it and move it into a new folder called Archive.')).toEqual(['Archive']);
  expect(namedDestinations('save them to a folder named "Old Stuff" on D:')).toEqual(['Old Stuff']);
  expect(namedDestinations('what is in the downloads folder')).toEqual([]);
  expect(namedDestinations('open the folder called Games')).toEqual([]);
});

test('a described website is not the same as just "a website"', () => {
  expect(describesSite('build me a website for my band with a tour page')).toBe(true);
  expect(describesSite('make a website about bees in D:\\Dev\\Bees')).toBe(true);
  expect(describesSite('make me a website')).toBe(false);
  expect(describesSite('make me a website in D:\\Dev\\Site')).toBe(false);
  expect(describesSite('make a website for me please')).toBe(false);
});
