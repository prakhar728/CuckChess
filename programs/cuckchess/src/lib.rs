//! Test-only settlement. Separate program IDs pin the practice and Devnet USDC builds.
#![allow(unexpected_cfgs, deprecated)]
use anchor_lang::{prelude::*, solana_program::sysvar::instructions};
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount, Transfer};

#[cfg(feature = "devnet-usdc")]
declare_id!("85PBmtYCPXipYqycvw1vU8qeeM7rCk4vK65h6xFsDyky");
#[cfg(feature = "devnet-usdc")]
const TEST_USDC: Pubkey = pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
#[cfg(not(feature = "devnet-usdc"))]
declare_id!("HAhDniNzfPwKsHfFE9Rp4A8BaA59azopDEDPq9rWMEh3");
const UNIT: u64 = 1_000_000;
const ENTRY: u64 = 5 * UNIT;
const MOVE: u64 = UNIT / 10;
const WAITING: u8 = 0;
const FUNDED: u8 = 1;
const PLAYING: u8 = 2;
const PAID: u8 = 3;
const REFUNDED: u8 = 4;
const ED25519: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");

fn on_curve(key: Pubkey) -> bool {
    use solana_curve25519::edwards::{validate_edwards, PodEdwardsPoint};
    validate_edwards(&PodEdwardsPoint(key.to_bytes()))
}

#[program]
pub mod cuckchess {
    use super::*;

    pub fn init_test_mint(_ctx: Context<InitMint>) -> Result<()> {
        require!(!cfg!(feature = "devnet-usdc"), Problem::Terms);
        Ok(())
    }

    pub fn faucet(ctx: Context<Faucet>) -> Result<()> {
        require!(!cfg!(feature = "devnet-usdc"), Problem::Terms);
        let accounts = MintTo {
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.destination.to_account_info(),
            authority: ctx.accounts.mint.to_account_info(),
        };
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                accounts,
                &[&[b"practice", &[ctx.bumps.mint]]],
            ),
            50 * UNIT,
        )
    }

    pub fn create_match(
        ctx: Context<Create>,
        id: [u8; 8],
        opponent: Pubkey,
        referee: Pubkey,
        session: Pubkey,
        cap: u64,
    ) -> Result<()> {
        let a = &ctx.accounts;
        let owner = a.player.key();
        require!(
            (6 * UNIT..=50 * UNIT).contains(&cap) && cap % UNIT == 0,
            Problem::Terms
        );
        require!(
            id != [0; 8]
                && owner != opponent
                && on_curve(opponent)
                && on_curve(referee)
                && ![owner, opponent, Pubkey::default()].contains(&referee)
                && opponent != Pubkey::default(),
            Problem::Terms
        );
        let g = &mut ctx.accounts.game;
        g.players = [owner, opponent];
        g.referee = referee;
        g.id = id;
        g.bump = ctx.bumps.game;
        g.cap = cap;
        g.mint = ctx.accounts.mint.key();
        g.deadline = Clock::get()?.unix_timestamp + 180;
        g.check_key(session)?;
        g.sessions[0] = session;
        g.state = WAITING;
        deposit(
            &ctx.accounts.source,
            &ctx.accounts.vault,
            &ctx.accounts.player,
            &ctx.accounts.token_program,
            cap,
        )
    }

    // The joiner signs the expected terms, including who can adjudicate.
    pub fn join_match(
        ctx: Context<Join>,
        session: Pubkey,
        cap: u64,
        referee: Pubkey,
    ) -> Result<()> {
        let a = ctx.accounts;
        let g = &mut a.game;
        g.live(WAITING)?;
        require!(g.cap == cap && g.referee == referee, Problem::Terms);
        g.check_key(session)?;
        g.sessions[1] = session;
        g.state = FUNDED;
        deposit(&a.source, &a.vault, &a.player, &a.token_program, cap)
    }

    pub fn start_match(ctx: Context<Start>) -> Result<()> {
        let g = &mut ctx.accounts.game;
        g.live(FUNDED)?;
        let clock = Clock::get()?;
        g.state = PLAYING;
        g.slot = clock.slot;
        g.deadline = clock.unix_timestamp + 3600;
        Ok(())
    }

    pub fn cancel_match(ctx: Context<Cancel>) -> Result<()> {
        let a = ctx.accounts;
        require!(a.game.state == WAITING, Problem::State);
        a.game.state = REFUNDED;
        a.game
            .release(&a.vault, &a.return_to, &a.token_program, a.game.cap)
    }

    // Anyone can trigger an expired refund. Token destinations are constrained.
    pub fn claim_timeout(ctx: Context<Refund>) -> Result<()> {
        let a = ctx.accounts;
        let g = &mut a.game;
        require!(g.state <= PLAYING, Problem::State);
        require!(Clock::get()?.unix_timestamp >= g.deadline, Problem::Clock);
        let both = g.state != WAITING;
        g.state = REFUNDED;
        g.release(&a.vault, &a.white, &a.token_program, g.cap)?;
        if both {
            g.release(&a.vault, &a.black, &a.token_program, g.cap)?;
        }
        Ok(())
    }

    // result 0 = white, 1 = black, 2 = draw. Each nonzero charge must
    // match a verified session voucher immediately preceding settlement.
    pub fn settle_match(
        ctx: Context<Settle>,
        result: u8,
        plies: u32,
        receipt: [u8; 32],
    ) -> Result<()> {
        let a = ctx.accounts;
        let g = &mut a.game;
        g.live(PLAYING)?;
        require!(receipt != [0; 32] && result <= 2, Problem::Terms);
        let fees = charges(g.cap, plies);
        let mut back = 1;
        for i in [1, 0] {
            if fees[i] > 0 {
                let ix = instructions::get_instruction_relative(-back, &a.instructions)?;
                check_voucher(&ix, g, i, fees[i])?;
                back += 1;
            }
        }
        let payouts = split(g.cap, result, fees);
        g.receipt = receipt;
        g.result = result;
        g.plies = plies;
        g.state = PAID;
        g.release(&a.vault, &a.white, &a.token_program, payouts[0])?;
        g.release(&a.vault, &a.black, &a.token_program, payouts[1])
    }
}

fn charges(cap: u64, plies: u32) -> [u64; 2] {
    let n = u64::from(plies);
    [n.div_ceil(2), n / 2].map(|count| (count * MOVE).min(cap - ENTRY))
}
fn split(cap: u64, result: u8, fees: [u64; 2]) -> [u64; 2] {
    let mut amounts = [cap; 2];
    if result < 2 {
        let winner = result as usize;
        let loss = ENTRY + fees[1 - winner];
        amounts[winner] += loss;
        amounts[1 - winner] -= loss;
    }
    amounts
}

fn check_voucher(
    ix: &anchor_lang::solana_program::instruction::Instruction,
    g: &Account<Match>,
    side: usize,
    charge: u64,
) -> Result<()> {
    // Only accept the single, self-contained ed25519 instruction emitted by
    // web3.js. All three offsets must reference this same instruction.
    let data = &ix.data;
    require!(
        ix.program_id == ED25519
            && ix.accounts.is_empty()
            && data.len() == 162
            && data[..16] == [1, 0, 48, 0, 255, 255, 16, 0, 255, 255, 112, 0, 50, 0, 255, 255],
        Problem::Voucher
    );
    require!(
        data[16..48] == g.sessions[side].to_bytes(),
        Problem::Voucher
    );
    let (channel, _) = Pubkey::find_program_address(
        &[
            b"channel",
            g.players[side].as_ref(),
            g.key().as_ref(),
            g.mint.as_ref(),
            g.sessions[side].as_ref(),
            &g.id,
            &g.slot.to_le_bytes(),
        ],
        &crate::ID,
    );
    let msg = &data[112..];
    require!(
        msg[..2] == [86, 1]
            && msg[2..34] == channel.to_bytes()
            && msg[34..42] == charge.to_le_bytes()
            && msg[42..] == g.deadline.to_le_bytes(),
        Problem::Voucher
    );
    Ok(())
}

fn deposit<'info>(
    from: &Account<'info, TokenAccount>,
    to: &Account<'info, TokenAccount>,
    who: &Signer<'info>,
    program: &Program<'info, Token>,
    amount: u64,
) -> Result<()> {
    token::transfer(
        CpiContext::new(
            program.to_account_info(),
            Transfer {
                from: from.to_account_info(),
                to: to.to_account_info(),
                authority: who.to_account_info(),
            },
        ),
        amount,
    )
}

#[account]
#[derive(InitSpace)]
pub struct Match {
    pub players: [Pubkey; 2],
    pub sessions: [Pubkey; 2],
    pub referee: Pubkey,
    pub mint: Pubkey,
    pub id: [u8; 8],
    pub cap: u64,
    pub deadline: i64,
    pub slot: u64,
    pub receipt: [u8; 32],
    pub plies: u32,
    pub result: u8,
    pub bump: u8,
    pub state: u8,
}
impl Match {
    fn live(&self, state: u8) -> Result<()> {
        require!(self.state == state, Problem::State);
        require!(Clock::get()?.unix_timestamp < self.deadline, Problem::Clock);
        Ok(())
    }
    fn check_key(&self, key: Pubkey) -> Result<()> {
        require!(
            on_curve(key)
                && !self.players.contains(&key)
                && key != self.referee
                && key != Pubkey::default()
                && !self.sessions.contains(&key),
            Problem::Terms
        );
        Ok(())
    }
}
trait Release<'info> {
    fn release(
        &self,
        from: &Account<'info, TokenAccount>,
        to: &Account<'info, TokenAccount>,
        program: &Program<'info, Token>,
        amount: u64,
    ) -> Result<()>;
}
impl<'info> Release<'info> for Account<'info, Match> {
    fn release(
        &self,
        from: &Account<'info, TokenAccount>,
        to: &Account<'info, TokenAccount>,
        program: &Program<'info, Token>,
        amount: u64,
    ) -> Result<()> {
        let signer: &[&[u8]] = &[b"match", self.players[0].as_ref(), &self.id, &[self.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                program.to_account_info(),
                Transfer {
                    from: from.to_account_info(),
                    to: to.to_account_info(),
                    authority: self.to_account_info(),
                },
                &[signer],
            ),
            amount,
        )
    }
}

#[derive(Accounts)]
pub struct InitMint<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init,payer=payer,seeds=[b"practice"],bump,mint::decimals=6,mint::authority=mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Faucet<'info> {
    #[account(mut,seeds=[b"practice"],bump)]
    pub mint: Account<'info, Mint>,
    #[account(mut,token::mint=mint)]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

fn allowed_mint(mint: &Account<Mint>) -> bool {
    #[cfg(feature = "devnet-usdc")]
    let accepted = TEST_USDC;
    #[cfg(not(feature = "devnet-usdc"))]
    let accepted = Pubkey::find_program_address(&[b"practice"], &crate::ID).0;
    mint.key() == accepted && mint.decimals == 6
}

#[derive(Accounts)]
#[instruction(id:[u8;8])]
pub struct Create<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(constraint=allowed_mint(&mint) @ Problem::Terms)]
    pub mint: Account<'info, Mint>,
    #[account(init,payer=player,space=8+Match::INIT_SPACE,seeds=[b"match",player.key().as_ref(),&id],bump)]
    pub game: Account<'info, Match>,
    #[account(init,payer=player,seeds=[b"vault",game.key().as_ref()],bump,token::mint=mint,token::authority=game)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut,token::mint=mint,token::authority=player)]
    pub source: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}
#[derive(Accounts)]
pub struct Join<'info> {
    #[account(address=game.players[1])]
    pub player: Signer<'info>,
    #[account(mut)]
    pub game: Account<'info, Match>,
    #[account(mut,seeds=[b"vault",game.key().as_ref()],bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut,token::authority=player,constraint=source.mint==game.mint)]
    pub source: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}
#[derive(Accounts)]
pub struct Start<'info> {
    pub referee: Signer<'info>,
    #[account(mut,has_one=referee)]
    pub game: Account<'info, Match>,
}
#[derive(Accounts)]
pub struct Cancel<'info> {
    #[account(address=game.players[0])]
    pub player: Signer<'info>,
    #[account(mut)]
    pub game: Account<'info, Match>,
    #[account(mut,seeds=[b"vault",game.key().as_ref()],bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut,token::authority=player)]
    pub return_to: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}
fn destination(account: &Account<TokenAccount>, owner: Pubkey, mint: Pubkey) -> bool {
    let ata = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    let (expected, _) =
        Pubkey::find_program_address(&[owner.as_ref(), token::ID.as_ref(), mint.as_ref()], &ata);
    account.key() == expected && account.owner == owner && account.mint == mint
}
#[derive(Accounts)]
pub struct Refund<'info> {
    #[account(mut)]
    pub game: Account<'info, Match>,
    #[account(mut,seeds=[b"vault",game.key().as_ref()],bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut,constraint=destination(&white,game.players[0],game.mint))]
    pub white: Account<'info, TokenAccount>,
    #[account(mut,constraint=game.state==WAITING || destination(&black,game.players[1],game.mint))]
    pub black: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}
#[derive(Accounts)]
pub struct Settle<'info> {
    pub referee: Signer<'info>,
    #[account(mut,has_one=referee)]
    pub game: Account<'info, Match>,
    #[account(mut,seeds=[b"vault",game.key().as_ref()],bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut,constraint=destination(&white,game.players[0],game.mint))]
    pub white: Account<'info, TokenAccount>,
    #[account(mut,constraint=destination(&black,game.players[1],game.mint))]
    pub black: Account<'info, TokenAccount>,
    /// CHECK: the instructions sysvar is checked by address and read through checked APIs.
    #[account(address=instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}
#[error_code]
pub enum Problem {
    #[msg("Unexpected participant, limit or signing key")]
    Terms,
    #[msg("Match state has changed")]
    State,
    #[msg("Outside the permitted time window")]
    Clock,
    #[msg("Invalid channel, signer, expiry or cumulative amount")]
    Voucher,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conservation_and_cap() {
        for cap in 6..=50 {
            let cap = cap * UNIT;
            for n in (0..1000).chain([u32::MAX]) {
                let fees = charges(cap, n);
                assert!(fees[0] >= fees[1] && fees[0] - fees[1] <= MOVE);
                for r in 0..=2 {
                    let p = split(cap, r, fees);
                    assert_eq!(p[0] + p[1], cap * 2);
                    for i in 0..2 {
                        assert!(p[i] >= cap - ENTRY - fees[i]);
                        if r == 2 {
                            assert_eq!(p[i], cap);
                        }
                    }
                }
            }
        }
    }
}
